/**
 * The gateway budget ledger in ClickHouse.
 */

import {
  type GatewayBudgetLedgerStatus,
  type GatewayBudgetResource,
  type GatewayLedgerScope,
  type GatewayBudgetWindow,
  computeBucketPeriodFloorMs,
  computeBudgetPeriodFloorMs,
  currentPeriodStart,
  PROVIDER_BUCKET_SEPARATOR,
  nanoUsdToDecimalString,
  parseSummedNanoUsd,
} from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";
import { type Instant, nowInstant, Temporal, toDate } from "@langwatch/time";

import { budgetSpendTargetsFor } from "../../rules/gateway-budget-spend-targets.rules.ts";
import type {
  GatewayBudgetSpendRepository,
  GatewayBudgetSpendRecord,
  ModelSpend,
} from "../gateway-budget-spend.repository.ts";
import type { GatewayClickHouseResolver } from "./clickhouse.gateway-session.store.ts";

const EVENTS_TABLE = "gateway_budget_ledger_events" as const;
const TOTALS_TABLE = "gateway_budget_scope_totals" as const;

/**
 * Wide enough to cover a month-long recurring window; narrow enough that the read prunes to a
 * handful of `toYYYYMM(OccurredAt)` partitions.
 */
const RECENT_EVENTS_LOOKBACK_DAYS = 90;

const DEBIT_INSERT_SETTINGS = { async_insert: 1, wait_for_async_insert: 1 } as const;

/**
 * Lets the server drop a debit another sender stored after this one looked. The token has to count
 * for async inserts and for the view that adds the totals, which our server's defaults leave out.
 */
const COUNT_TOKEN_SETTINGS = {
  async_insert_deduplicate: 1,
  deduplicate_blocks_in_dependent_materialized_views: 1,
} as const;

/** How long a project's debits go without a token once its server refused one. */
const TOKEN_REFUSAL_KEPT_MS = 60 * 60_000;

const logger = createLogger("langwatch:gateway:budget-clickhouse-repository");

/** ClickHouse's SUPPORT_IS_DISABLED, refused before a row is stored. */
function isTokenRefusal(error: unknown): boolean {
  return error instanceof Error && "code" in error && String(error.code) === "344";
}

type BudgetDebitRow = {
  tenantId: string;
  budgetId: string;
  scope: GatewayLedgerScope;
  scopeId: string;
  window: GatewayBudgetWindow;
  virtualKeyId: string;
  providerCredentialId?: string | null;
  /** ModelProvider the request was dispatched to, when the gateway said. */
  providerKey?: string | null;
  gatewayRequestId: string;
  /**
   * The amount a caller states; `AmountUSD` is derived from this one so the two can't drift,
   * since a `Decimal(18, 6)` can't hold a nano figure.
   */
  amountNanoUsd: number;
  tokensInput: number;
  tokensOutput: number;
  tokensCacheRead: number;
  tokensCacheWrite: number;
  model: string;
  providerSlot?: string | null;
  durationMs?: number | null;
  status: GatewayBudgetLedgerStatus;
  occurredAt: Instant;
};

/**
 * Deliberately not a `GatewayBudgetScopeType`, so no budget can be created under it and every
 * enforcement read resolves real budgets first (ADR-088).
 */
const PULLED_USAGE_SCOPE = "pulled" as const;

/**
 * The ledger's storage key is `(TenantId, BudgetId, GatewayRequestId)` and demands one; this is
 * not a cuid, so it can never equal a real `GatewayBudget.id`. One shared value also keeps
 * pulled rows contiguous under the sorting key, so the read below stays an index seek.
 */
const PULLED_USAGE_BUDGET_ID = "pulled" as const;

/**
 * One pulled usage item, priced. Deliberately not a `BudgetDebitRow`: there is
 * no budget, no scope type and no gateway request behind any of this.
 */
type PulledUsageRow = {
  /** The org's hidden governance project — a storage partition, not the
   *  attribution. Who the money belongs to is `scopeId`. */
  tenantId: string;
  /** The source's team when it has one, else its organization. */
  scopeId: string;
  /** Dimension-only; cost and quantities excluded, so a correction matches. */
  restatementKey: string;
  amountNanoUsd: number;
  tokensInput: number;
  tokensOutput: number;
  tokensCacheRead: number;
  tokensCacheWrite: number;
  model: string;
  providerKey?: string | null;
  /** The provider's business bucket time. Stable under restatement. */
  occurredAt: Instant;
  /** Monotonic pull time — the ReplacingMergeTree version column. */
  observedAt: Instant;
};

/** What a scope spent outside the gateway, over a window. */
type PulledUsageTotals = {
  /** The exact total, in the nano-USD integer the items were priced in. */
  spentNanoUsd: number;
  /** The same total as its display string, derived from `spentNanoUsd`. */
  spentUsd: string;
  /** How many distinct usage items, after restatements collapse. */
  items: number;
  tokensInput: number;
  tokensOutput: number;
};

type ScopeSpend = {
  budgetId: string;
  scope: GatewayLedgerScope;
  scopeId: string;
  /** The exact total, in the nano-USD integer the debits were priced in. */
  spentNanoUsd: number;
  /** The same total as its display string, derived from `spentNanoUsd`. */
  spentUsd: string;
};

/** One bucket of a fanned-out budget and what it has spent this period. */
export type BucketSpend = {
  scopeId: string;
  /** The exact total, in the nano-USD integer the debits were priced in. */
  spentNanoUsd: number;
  /** The same total as its display string, derived from `spentNanoUsd`. */
  spentUsd: string;
};

/**
 * A per-bucket period boundary, as stored on `GatewayBudgetBucketBoundary`.
 * Callers batch-load these so the read stays one round-trip per budget.
 */
type BudgetBucketBoundary = {
  bucketScopeId: string;
  periodStartedAt: Instant;
};

/**
 * `scopeId` is the ledger bucket, not the budget's target: a provider-filtered budget and a
 * per-member GROUP allowance each accrue under their own key. `match: "prefix"` sums every
 * bucket under the key, for a GROUP budget's whole-group total.
 */
type BudgetSpendTarget = {
  budgetId: string;
  scope: GatewayLedgerScope;
  scopeId: string;
  window: GatewayBudgetWindow;
  match?: "exact" | "prefix";
  /**
   * Only meaningful with `match: "prefix"`: anchors the bucket's provider suffix so a filtered
   * group budget matches its own buckets, not an unfiltered sibling's.
   */
  bucketSuffix?: string | null;
  /**
   * Lower bound (unix ms) when the period boundary isn't the calendar one (MANUAL windows, or a
   * reset mid-period). Forces the raw-ledger read bounded by OccurredAt, since the rollup's
   * PeriodStart-equality fast path can't see a moved boundary.
   */
  periodFloorMs?: number;
};

/**
 * Read-shape for ledger events, scoped to whatever the caller needs (one VK, one budget, or all
 * VKs in a project). Field names mirror the equivalent Prisma row.
 */
type LedgerEventRow = {
  id: string; // GatewayRequestId — unique within (tenant, budget)
  budgetId: string;
  virtualKeyId: string;
  amountUsd: string; // Decimal-as-string
  model: string;
  providerSlot: string | null;
  tokensInput: number;
  tokensOutput: number;
  durationMs: number | null;
  status: GatewayBudgetLedgerStatus;
  occurredAt: Instant;
};

/**
 * Raw shape of a per-bucket spend row, in the ledger's column casing.
 */
type BucketSpendRow = { ScopeId: string; SpentNanoUSD: string };

/** Raw shape of a rollup total row, in the rollup's column casing. */
type RollupScopeRow = {
  BudgetId: string;
  Scope: string;
  ScopeId: string;
  SpentNanoUSD: string;
};

type ClickHouseClientFor = Awaited<ReturnType<GatewayClickHouseResolver>>;

/**
 * Everything the two per-bucket reads share: bound parameters, the bucket predicate, and any
 * per-bucket floors. Built once so the rollup and raw-ledger paths can't drift on which buckets
 * they mean.
 */
type BucketQueryShape = {
  params: Record<string, string | number | string[]>;
  tenantIds: string[];
  tenantPlaceholders: string;
  bucketFilter: string;
  /** One `ScopeId = x AND OccurredAt >= floor` term per moved boundary. */
  movedBoundaryPredicates: string[];
  movedBoundaryBuckets: string[];
  /** The template's own floor, or undefined while it sits on the calendar. */
  budgetFloorMs: number | undefined;
};

export class GatewayBudgetClickHouseRepository implements GatewayBudgetSpendRepository {
  static create(resolveClient: GatewayClickHouseResolver): GatewayBudgetClickHouseRepository {
    return new GatewayBudgetClickHouseRepository(resolveClient);
  }

  /** Projects on a server that refused a token, and until when that is taken as its answer. */
  private readonly withoutTokenUntil = new Map<string, number>();

  constructor(private readonly resolveClient: GatewayClickHouseResolver) {}

  /**
   * Idempotent at the ledger level (ReplacingMergeTree dedups on merge), but the
   * gateway_budget_scope_totals view adds up at INSERT time: the look before the insert keeps a
   * replay out, and the insert's token a second sender that looked at the same time.
   */
  async insertDebit(rows: BudgetDebitRow[]): Promise<void> {
    if (rows.length === 0) return;
    const tenantId = rows[0]!.tenantId;
    const gatewayRequestId = rows[0]!.gatewayRequestId;
    if (rows.some((r) => r.tenantId !== tenantId)) {
      throw new Error("GatewayBudgetClickHouseRepository.insertDebit: rows span multiple tenants");
    }
    if (rows.some((r) => r.gatewayRequestId !== gatewayRequestId)) {
      throw new Error(
        "GatewayBudgetClickHouseRepository.insertDebit: rows span multiple gateway_request_ids",
      );
    }

    if (await this.requestInLedger({ tenantId, gatewayRequestId })) {
      logger.debug(
        { tenantId, gatewayRequestId, batchSize: rows.length },
        "skipping replay — gateway_request_id already in ledger",
      );
      return;
    }

    await this.insertRows(rows);
  }

  /**
   * Whether the ledger holds the request: bounded by its id index once ready, unbounded before.
   * An index miss never alone declares a request new: the recent probe confirms it, so a lost
   * index row cannot double-debit a replay, and a hit there is counted as a found miss.
   */
  private async requestInLedger({
    tenantId,
    gatewayRequestId,
  }: {
    tenantId: string;
    gatewayRequestId: string;
  }): Promise<boolean> {
    const client = await this.resolveClient(tenantId);
    const probe = await client.query({
      query: `SELECT 1 FROM ${EVENTS_TABLE} WHERE TenantId = {tenantId:String} AND GatewayRequestId = {gatewayRequestId:String} {{idBound:gateway_budget_ledger_events.GatewayRequestId:gatewayRequestId}} LIMIT 1`,
      query_params: { tenantId, gatewayRequestId },
      format: "JSONEachRow",
      idBound: { fallback: "unbounded" },
    });
    return ((await probe.json()) as unknown[]).length > 0;
  }

  /** The ledger's own key, so whoever sends the same debit again sends the same token. */
  private static debitToken(rows: BudgetDebitRow[]): string {
    const { tenantId, gatewayRequestId } = rows[0]!;
    const budgetIds = [...new Set(rows.map((row) => row.budgetId))].toSorted();
    return JSON.stringify(["gateway-budget-debit", tenantId, gatewayRequestId, ...budgetIds]);
  }

  /**
   * Older servers (25.8 does) refuse a token that counts for a view on an async insert. A debit
   * must not fail for it, so there it is stored without one, and the look before stays its guard.
   */
  private async insertWithToken({
    tenantId,
    token,
    records,
  }: {
    tenantId: string;
    token: string;
    records: Record<string, unknown>[];
  }): Promise<void> {
    const client = await this.resolveClient(tenantId);
    const insert = (settings: Record<string, string | number>) =>
      client.insert({
        table: EVENTS_TABLE,
        values: records,
        format: "JSONEachRow",
        clickhouse_settings: { ...DEBIT_INSERT_SETTINGS, ...settings },
      });
    const now = nowInstant().epochMilliseconds;
    if ((this.withoutTokenUntil.get(tenantId) ?? 0) > now) {
      await insert({});
      return;
    }
    try {
      await insert({ ...COUNT_TOKEN_SETTINGS, insert_deduplication_token: token });
    } catch (error) {
      if (!isTokenRefusal(error)) throw error;
      this.withoutTokenUntil.set(tenantId, now + TOKEN_REFUSAL_KEPT_MS);
      logger.info({ tenantId }, "this ClickHouse takes no token on a budget debit, stored without");
      await insert({});
    }
  }

  /** Map + insert debit rows in one insert; shared by every probing insert path. */
  private async insertRows(rows: BudgetDebitRow[]): Promise<void> {
    const tenantId = rows[0]!.tenantId;
    const records = rows.map((r) => ({
      TenantId: r.tenantId,
      BudgetId: r.budgetId,
      Scope: GatewayBudgetClickHouseRepository.scopeToClickHouse(r.scope),
      ScopeId: r.scopeId,
      Window: GatewayBudgetClickHouseRepository.windowToClickHouse(r.window),
      VirtualKeyId: r.virtualKeyId,
      ProviderCredentialId: r.providerCredentialId ?? "",
      ProviderKey: r.providerKey ?? "",
      GatewayRequestId: r.gatewayRequestId,
      AmountNanoUSD: r.amountNanoUsd,
      AmountUSD: nanoUsdToDecimalString(BigInt(r.amountNanoUsd)),
      TokensInput: r.tokensInput,
      TokensOutput: r.tokensOutput,
      TokensCacheRead: r.tokensCacheRead,
      TokensCacheWrite: r.tokensCacheWrite,
      Model: r.model,
      ProviderSlot: r.providerSlot ?? "",
      DurationMS: r.durationMs ?? 0,
      Status: r.status.toLowerCase(),
      OccurredAt: toDate(r.occurredAt),
      EventTimestamp: nowInstant().epochMilliseconds,
    }));

    try {
      const token = GatewayBudgetClickHouseRepository.debitToken(rows);
      await this.insertWithToken({ tenantId, token, records });
    } catch (error) {
      logger.warn(
        { tenantId, count: rows.length, error },
        "failed to insert gateway budget ledger events",
      );
      throw error;
    }
  }

  /**
   * DIRECTLY with a provider, pulled from that provider's own record.
   * The pulled-usage write (ADR-088). Cost the customer already spent
   */
  async insertPulledUsageRows(rows: PulledUsageRow[]): Promise<void> {
    if (rows.length === 0) return;
    const tenantId = rows[0]!.tenantId;
    if (rows.some((r) => r.tenantId !== tenantId)) {
      throw new Error(
        "GatewayBudgetClickHouseRepository.insertPulledUsageRows: rows span multiple tenants",
      );
    }

    const fresh = await this.pulledRowsThatChanged({ tenantId, rows });
    if (fresh.length === 0) return;

    const client = await this.resolveClient(tenantId);
    const records = fresh.map((r) => ({
      TenantId: r.tenantId,
      BudgetId: PULLED_USAGE_BUDGET_ID,
      Scope: PULLED_USAGE_SCOPE,
      ScopeId: r.scopeId,
      // One lifetime bucket. These rows carry no budget and so no period; the
      // read bounds by OccurredAt, never by a budget's window.
      Window: "TOTAL",
      VirtualKeyId: "",
      ProviderCredentialId: "",
      ProviderKey: r.providerKey ?? "",
      GatewayRequestId: GatewayBudgetClickHouseRepository.pulledRequestId(r.restatementKey),
      AmountNanoUSD: r.amountNanoUsd,
      AmountUSD: nanoUsdToDecimalString(BigInt(r.amountNanoUsd)),
      TokensInput: r.tokensInput,
      TokensOutput: r.tokensOutput,
      TokensCacheRead: r.tokensCacheRead,
      TokensCacheWrite: r.tokensCacheWrite,
      Model: r.model || "unknown",
      ProviderSlot: "",
      DurationMS: 0,
      Status: "success",
      OccurredAt: toDate(r.occurredAt),
      // The ReplacingMergeTree version. Pull time, not bucket time: a
      // restatement of period P keeps P's OccurredAt, so ordering versions by
      // it would compare the period against itself.
      EventTimestamp: r.observedAt.epochMilliseconds,
    }));

    try {
      await client.insert({
        table: EVENTS_TABLE,
        values: records,
        format: "JSONEachRow",
        clickhouse_settings: { async_insert: 1, wait_for_async_insert: 1 },
      });
    } catch (error) {
      logger.error(
        { tenantId, count: fresh.length, error },
        "failed to insert pulled usage ledger rows",
      );
      throw error;
    }
  }

  /**
   * The subset of a pulled batch that actually says something new.
   */
  private async pulledRowsThatChanged({
    tenantId,
    rows,
  }: {
    tenantId: string;
    rows: PulledUsageRow[];
  }): Promise<PulledUsageRow[]> {
    const client = await this.resolveClient(tenantId);
    // `OccurredAt` is the partition key, so probing without it scans every partition the tenant
    // ever wrote. A restatement always carries its ORIGINAL bucket time, so any prior version
    // stays inside this span; the day of slack per side is for provider nudges, not correctness.
    const occurredAtMs = rows.map((r) => r.occurredAt.epochMilliseconds);
    const SPAN_SLACK_MS = 24 * 60 * 60 * 1000;
    const probe = await client.query({
      // ID_BOUND_SKIP: bounded by the pulled rows' own bucket times, which a restatement keeps.
      query: `
        SELECT GatewayRequestId,
               argMax(AmountNanoUSD, EventTimestamp)    AS AmountNanoUSD,
               argMax(TokensInput, EventTimestamp)      AS TokensInput,
               argMax(TokensOutput, EventTimestamp)     AS TokensOutput,
               argMax(TokensCacheRead, EventTimestamp)  AS TokensCacheRead,
               argMax(TokensCacheWrite, EventTimestamp) AS TokensCacheWrite
        FROM ${EVENTS_TABLE}
        WHERE TenantId = {tenantId:String}
          AND BudgetId = {budgetId:String}
          AND OccurredAt >= fromUnixTimestamp64Milli({fromMs:Int64})
          AND OccurredAt <= fromUnixTimestamp64Milli({toMs:Int64})
          AND GatewayRequestId IN {requestIds:Array(String)}
        GROUP BY GatewayRequestId`,
      query_params: {
        tenantId,
        budgetId: PULLED_USAGE_BUDGET_ID,
        fromMs: Math.min(...occurredAtMs) - SPAN_SLACK_MS,
        toMs: Math.max(...occurredAtMs) + SPAN_SLACK_MS,
        requestIds: rows.map((r) =>
          GatewayBudgetClickHouseRepository.pulledRequestId(r.restatementKey),
        ),
      },
      format: "JSONEachRow",
    });
    const existing = new Map(
      (
        (await probe.json()) as ({ GatewayRequestId: string } & Record<string, string | number>)[]
      ).map((r) => [r.GatewayRequestId, r]),
    );

    return rows.filter((row) => {
      const seen = existing.get(
        GatewayBudgetClickHouseRepository.pulledRequestId(row.restatementKey),
      );
      if (!seen) return true;
      return !(
        BigInt(seen.AmountNanoUSD ?? 0) === BigInt(row.amountNanoUsd) &&
        Number(seen.TokensInput) === row.tokensInput &&
        Number(seen.TokensOutput) === row.tokensOutput &&
        Number(seen.TokensCacheRead) === row.tokensCacheRead &&
        Number(seen.TokensCacheWrite) === row.tokensCacheWrite
      );
    });
  }

  /**
   * Pulled cost for one org/team scope, collapsed to one row per usage item.
   */
  async readPulledUsageTotals({
    tenantId,
    scopeIds,
    from,
    to,
  }: {
    tenantId: string;
    /** The org id, the team id, or both — whichever the caller can see. */
    scopeIds: string[];
    from: Instant;
    to: Instant;
  }): Promise<PulledUsageTotals> {
    const empty: PulledUsageTotals = {
      spentNanoUsd: 0,
      spentUsd: "0",
      items: 0,
      tokensInput: 0,
      tokensOutput: 0,
    };
    if (scopeIds.length === 0) return empty;

    const client = await this.resolveClient(tenantId);
    const result = await client.query({
      query: `
        SELECT
          toString(sum(Amount))  AS SpentNanoUSD,
          count()                AS Items,
          toString(sum(TokensIn))  AS TokensInput,
          toString(sum(TokensOut)) AS TokensOutput
        FROM (
          SELECT
            GatewayRequestId,
            argMax(AmountNanoUSD, EventTimestamp) AS Amount,
            argMax(TokensInput, EventTimestamp)   AS TokensIn,
            argMax(TokensOutput, EventTimestamp)  AS TokensOut
          FROM ${EVENTS_TABLE}
          WHERE TenantId = {tenantId:String}
            AND Scope = {scope:String}
            AND ScopeId IN {scopeIds:Array(String)}
            AND OccurredAt >= fromUnixTimestamp64Milli({fromMs:Int64})
            AND OccurredAt <  fromUnixTimestamp64Milli({toMs:Int64})
          GROUP BY GatewayRequestId
        )`,
      query_params: {
        tenantId,
        scope: PULLED_USAGE_SCOPE,
        scopeIds,
        fromMs: from.epochMilliseconds,
        toMs: to.epochMilliseconds,
      },
      format: "JSONEachRow",
    });
    const [row] = (await result.json()) as {
      SpentNanoUSD: string;
      Items: string | number;
      TokensInput: string;
      TokensOutput: string;
    }[];
    if (!row) return empty;

    const nano = BigInt(row.SpentNanoUSD || "0");
    return {
      spentNanoUsd: parseSummedNanoUsd(nano),
      spentUsd: nanoUsdToDecimalString(nano),
      items: Number(row.Items ?? 0),
      tokensInput: Number(row.TokensInput ?? 0),
      tokensOutput: Number(row.TokensOutput ?? 0),
    };
  }

  /**
   * The budgets already on one request, bounded by the id index once ready; a miss confirms
   * against the recent ledger, so a lost index row cannot double-debit.
   */
  private async budgetsOnRequest({
    tenantId,
    gatewayRequestId,
    budgetIds,
  }: {
    tenantId: string;
    gatewayRequestId: string;
    budgetIds: string[];
  }): Promise<{ BudgetId: string; ScopeId: string }[]> {
    const client = await this.resolveClient(tenantId);
    const probe = await client.query({
      query: `SELECT DISTINCT BudgetId, ScopeId FROM ${EVENTS_TABLE} WHERE TenantId = {tenantId:String} AND GatewayRequestId = {requestId:String} AND BudgetId IN {budgetIds:Array(String)} {{idBound:gateway_budget_ledger_events.GatewayRequestId:requestId}}`,
      query_params: { tenantId, requestId: gatewayRequestId, budgetIds },
      format: "JSONEachRow",
      idBound: { fallback: "unbounded" },
    });
    return (await probe.json()) as { BudgetId: string; ScopeId: string }[];
  }

  /**
   * One request charges several budgets, a row each, so the look is per budget: one for the whole
   * request would skip every budget after the first. Each budget is an insert of its own, so a
   * second sender that knows more budgets still sends the same tokens.
   */
  async insertDebitsForBudgets(rows: BudgetDebitRow[]): Promise<void> {
    if (rows.length === 0) return;
    const tenantId = rows[0]!.tenantId;
    const gatewayRequestId = rows[0]!.gatewayRequestId;
    if (rows.some((r) => r.tenantId !== tenantId)) {
      throw new Error(
        "GatewayBudgetClickHouseRepository.insertDebitsForBudgets: rows span multiple tenants",
      );
    }
    if (rows.some((r) => r.gatewayRequestId !== gatewayRequestId)) {
      throw new Error(
        "GatewayBudgetClickHouseRepository.insertDebitsForBudgets: rows span multiple gateway_request_ids",
      );
    }
    const budgetIds = [...new Set(rows.map((r) => r.budgetId))];
    const probed = await this.budgetsOnRequest({ tenantId, gatewayRequestId, budgetIds });
    const existing = new Map(probed.map((r) => [r.BudgetId, r.ScopeId]));
    // A budget already on this request suppresses the row (idempotent replay) — unless the
    // existing row names a DIFFERENT bucket, since the ledger key has no bucket in it. That
    // silently drops one side's spend from whichever bucket enforcement reads.
    for (const row of rows) {
      const seenScopeId = existing.get(row.budgetId);
      if (seenScopeId === undefined || seenScopeId === row.scopeId) continue;
      logger.error(
        {
          tenantId,
          gatewayRequestId,
          budgetId: row.budgetId,
          scope: row.scope,
          droppedScopeId: row.scopeId,
          existingScopeId: seenScopeId,
          reason: "this budget was already claimed on the request",
        },
        "dropping a budget debit that would land in a different bucket",
      );
    }
    const fresh = rows.filter((r) => !existing.has(r.budgetId));
    const freshBudgetIds = [...new Set(fresh.map((row) => row.budgetId))];
    // A job that ran again beside an insert still under way could send that one twice.
    const ended = await Promise.allSettled(
      freshBudgetIds.map((id) => this.insertRows(fresh.filter((row) => row.budgetId === id))),
    );
    const failed = ended.find((insert) => insert.status === "rejected");
    if (failed !== undefined) throw failed.reason;
  }

  /**
   * Read current-period spend for a set of budgets from the materialised
   * view. Returns one ScopeSpend per budget requested; missing budgets
   * are reported with spentUsd = "0".
   */
  async findSpendForBudgets(
    tenantId: string,
    budgets: GatewayBudgetResource[] | BudgetSpendTarget[],
    // The instant the read is anchored to. Injectable so a test that wrote
    // a debit at a known time can read the same period deterministically
    // instead of racing the wall clock across a MINUTE or HOUR boundary.
    now: Instant = nowInstant(),
  ): Promise<ScopeSpend[]> {
    return this.findSpendForTargetsAcrossTenants(
      [tenantId],
      GatewayBudgetClickHouseRepository.toSpendTargets(budgets, now),
      now,
    );
  }

  /**
   * Same as `findSpendForBudgets` but sums across tenants (projects): an ORG/TEAM/PRINCIPAL-scoped
   * budget accumulates ledger rows under whichever project actually emitted the trace, since
   * TenantId on the ledger row is the project, not the budget's scope.
   */
  async findSpendForBudgetsAcrossTenants(
    tenantIds: string[],
    budgets: GatewayBudgetResource[] | BudgetSpendTarget[],
    now: Instant = nowInstant(),
  ): Promise<ScopeSpend[]> {
    return this.readTargetSpend({
      tenantIds,
      targets: GatewayBudgetClickHouseRepository.toSpendTargets(budgets, now),
      now,
    });
  }

  /** The same read as `findSpendForBudgetsAcrossTenants`, abandoned (retries too) on abort. */
  async findSpendForBudgetsAcrossTenantsUntil({
    tenantIds,
    budgets,
    signal,
  }: {
    tenantIds: string[];
    budgets: GatewayBudgetResource[] | BudgetSpendTarget[];
    signal: AbortSignal;
  }): Promise<ScopeSpend[]> {
    const now = nowInstant();
    return this.readTargetSpend({
      tenantIds,
      targets: GatewayBudgetClickHouseRepository.toSpendTargets(budgets, now),
      now,
      signal,
    });
  }

  /**
   * The one spend read. Sums the rollup for each target's bucket in its own
   * current period, across every tenant given.
   */
  async findSpendForTargetsAcrossTenants(
    tenantIds: string[],
    targets: BudgetSpendTarget[],
    now: Instant = nowInstant(),
  ): Promise<ScopeSpend[]> {
    return this.readTargetSpend({ tenantIds, targets, now });
  }

  private async readTargetSpend({
    tenantIds,
    targets,
    now,
    signal,
  }: {
    tenantIds: string[];
    targets: BudgetSpendTarget[];
    now: Instant;
    signal?: AbortSignal;
  }): Promise<ScopeSpend[]> {
    if (targets.length === 0 || tenantIds.length === 0) return [];

    // Two reads, because a target whose boundary has moved cannot be
    // answered from the rollup: the rollup's buckets are keyed by calendar
    // PeriodStart and pre-aggregate the whole bucket, so a floor sitting
    // inside one is unanswerable there.
    const spends = await this.readFlooredTargetSpend({ tenantIds, targets, signal });
    for (const [window, targetsForWindow] of GatewayBudgetClickHouseRepository.targetsByWindow(
      targets,
    )) {
      spends.push(
        ...(await this.readRollupTargetSpend({
          tenantIds,
          window,
          targets: targetsForWindow,
          now,
          signal,
        })),
      );
    }

    const byBudget = new Map<string, ScopeSpend>();
    for (const spend of spends) byBudget.set(spend.budgetId, spend);
    return targets.map(
      (t) =>
        byBudget.get(t.budgetId) ?? {
          budgetId: t.budgetId,
          scope: t.scope,
          scopeId: t.scopeId,
          ...GatewayBudgetClickHouseRepository.spentFromNano(0n),
        },
    );
  }

  /**
   * Spend for targets whose period floor has moved off the calendar (MANUAL, anchored, or reset
   * mid-period): the rollup's calendar bucket can't answer it, so the total is summed straight
   * off the ledger. An anchored budget lives here permanently.
   */
  private async readFlooredTargetSpend({
    tenantIds,
    targets,
    signal,
  }: {
    tenantIds: string[];
    targets: BudgetSpendTarget[];
    signal?: AbortSignal;
  }): Promise<ScopeSpend[]> {
    const floored = targets.filter((t) => t.periodFloorMs !== undefined);
    if (floored.length === 0) return [];

    const sums = GatewayBudgetClickHouseRepository.flooredTargetSums(floored);
    // The table partitions by toYYYYMM(OccurredAt), and each target's own
    // floor is already inside its sumIf. Repeating the earliest of them as a
    // WHERE term is what lets ClickHouse prune partitions before the scan:
    // without it the read walks every month the tenant has ever written,
    // cold storage included, to sum a window that is usually this one.
    const earliestFloorMs = Math.min(...floored.map((t) => t.periodFloorMs ?? 0));
    try {
      const client = await this.resolveClient(tenantIds[0]!);
      const result = await client.query({
        query: `
            SELECT
              ${sums.sql}
            FROM ${EVENTS_TABLE} FINAL
            WHERE TenantId IN (${GatewayBudgetClickHouseRepository.tenantPlaceholders(tenantIds)})
              AND Status = 'success'
              AND OccurredAt >= fromUnixTimestamp64Milli({earliestFloor:Int64})
          `,
        query_params: {
          ...GatewayBudgetClickHouseRepository.tenantParams(tenantIds),
          ...sums.params,
          earliestFloor: earliestFloorMs,
        },
        format: "JSONEachRow",
        tenantIds,
        ...(signal && { signal }),
      });
      const rows = (await result.json()) as Record<string, string>[];
      const row = rows[0] ?? {};
      return floored.map((t, i) => ({
        budgetId: t.budgetId,
        scope: t.scope,
        scopeId: t.scopeId,
        ...GatewayBudgetClickHouseRepository.spentFromNano(row[`T${i}`] ?? "0"),
      }));
    } catch (error) {
      logger.warn(
        { tenantIds, targets: floored.length, error },
        "failed to read boundary-floored gateway budget spend",
      );
      throw error;
    }
  }

  /**
   * Spend for one window's worth of targets, read off the rollup. It already
   * holds one pre-aggregated row per bucket per period, so every bucket in
   * the window is asked for at once and stitched back onto its budget after.
   */
  private async readRollupTargetSpend(args: {
    tenantIds: string[];
    window: GatewayBudgetWindow;
    targets: BudgetSpendTarget[];
    now: Instant;
    signal?: AbortSignal;
  }): Promise<ScopeSpend[]> {
    const { tenantIds, window, targets, now, signal } = args;
    const scopeFilter = GatewayBudgetClickHouseRepository.rollupScopeFilter(targets);
    try {
      // Any tenant resolves the client: the query hits
      // `gateway_budget_scope_totals`, a single physical table, and
      // `resolveClient` only differs by project for routing.
      const client = await this.resolveClient(tenantIds[0]!);
      const result = await client.query({
        query: `
            SELECT
              BudgetId,
              Scope,
              ScopeId,
              toString(sumMerge(SpendNanoUSD)) AS SpentNanoUSD
            FROM ${TOTALS_TABLE}
            WHERE TenantId IN (${GatewayBudgetClickHouseRepository.tenantPlaceholders(tenantIds)})
              AND Window = {window:String}
              AND PeriodStart = fromUnixTimestamp64Milli({periodStart:Int64})
              AND (${scopeFilter.sql})
            GROUP BY BudgetId, Scope, ScopeId
          `,
        query_params: {
          ...GatewayBudgetClickHouseRepository.tenantParams(tenantIds),
          ...scopeFilter.params,
          window: GatewayBudgetClickHouseRepository.windowToClickHouse(window),
          periodStart: currentPeriodStart(window, now).epochMilliseconds,
        },
        format: "JSONEachRow",
        tenantIds,
        ...(signal && { signal }),
      });
      const rows = (await result.json()) as RollupScopeRow[];
      return targets.map((t) => ({
        budgetId: t.budgetId,
        scope: t.scope,
        scopeId: t.scopeId,
        ...GatewayBudgetClickHouseRepository.spentFromNano(
          GatewayBudgetClickHouseRepository.sumRollupRowsForTarget(rows, t),
        ),
      }));
    } catch (error) {
      logger.warn(
        { tenantIds, window, error },
        "failed to read gateway budget scope totals across tenants",
      );
      throw error;
    }
  }

  /**
   * Every bucket of one fanned-out budget, with what that bucket has spent in the
   * current period.
   */
  async findBucketSpendBreakdownForBudget(args: {
    budget: GatewayBudgetSpendRecord;
    tenantIds: string[];
    boundaries: BudgetBucketBoundary[];
    now?: Instant;
  }): Promise<BucketSpend[]> {
    const { budget, tenantIds, boundaries } = args;
    const now = args.now ?? nowInstant();
    if (tenantIds.length === 0) return [];

    const shape = GatewayBudgetClickHouseRepository.bucketQueryShape({
      budget,
      tenantIds,
      boundaries,
      now,
    });
    const client = await this.resolveClient(tenantIds[0]!);
    const spentByBucket =
      shape.budgetFloorMs === undefined
        ? await this.rollupBucketSpend({ client, shape, budget, now })
        : await this.flooredBucketSpend({ client, shape, budget });

    return [...spentByBucket.entries()]
      .map(([scopeId, raw]) => ({
        scopeId,
        ...GatewayBudgetClickHouseRepository.spentFromNano(raw),
      }))
      .toSorted((a, b) => (a.scopeId < b.scopeId ? -1 : 1));
  }

  /**
   * Bucket spend for a budget still on its calendar boundary. The rollup
   * pre-aggregates one row per bucket per period, which is exactly the question
   * being asked.
   */
  private async rollupBucketSpend(args: {
    client: ClickHouseClientFor;
    shape: BucketQueryShape;
    budget: GatewayBudgetSpendRecord;
    now: Instant;
  }): Promise<Map<string, string>> {
    const { client, shape, budget, now } = args;
    const spentByBucket = new Map<string, string>();
    try {
      const result = await client.query({
        query: `
          SELECT
            ScopeId,
            toString(sumMerge(SpendNanoUSD)) AS SpentNanoUSD
          FROM ${TOTALS_TABLE}
          WHERE TenantId IN (${shape.tenantPlaceholders})
            AND Scope = {scope:String}
            AND Window = {window:String}
            AND PeriodStart = fromUnixTimestamp64Milli({periodStart:Int64})
            AND ${shape.bucketFilter}
          GROUP BY ScopeId
        `,
        query_params: {
          ...shape.params,
          periodStart: currentPeriodStart(budget.window, now).epochMilliseconds,
        },
        format: "JSONEachRow",
        tenantIds: shape.tenantIds,
      });
      for (const row of (await result.json()) as BucketSpendRow[]) {
        spentByBucket.set(row.ScopeId, row.SpentNanoUSD);
      }
    } catch (error) {
      logger.warn(
        { tenantIds: shape.tenantIds, budgetId: budget.id, error },
        "failed to read gateway budget bucket spend from the rollup",
      );
      throw error;
    }

    if (shape.movedBoundaryPredicates.length === 0) return spentByBucket;

    for (const bucketScopeId of shape.movedBoundaryBuckets) {
      spentByBucket.delete(bucketScopeId);
    }
    for (const row of await this.readFlooredBucketSpend({
      client,
      shape,
      budgetId: budget.id,
      floorPredicate: `(${shape.movedBoundaryPredicates.join(" OR ")})`,
    })) {
      spentByBucket.set(row.ScopeId, row.SpentNanoUSD);
    }
    return spentByBucket;
  }

  /**
   * Bucket spend for a budget whose own boundary moved (MANUAL, or a template reset mid-period):
   * the rollup's calendar bucket can't answer it, so the read goes to the raw ledger. Buckets
   * with a boundary of their own keep it; every other bucket reads the template's floor.
   */
  private async flooredBucketSpend(args: {
    client: ClickHouseClientFor;
    shape: BucketQueryShape;
    budget: GatewayBudgetSpendRecord;
  }): Promise<Map<string, string>> {
    const { client, shape, budget } = args;
    const templateFloor = "OccurredAt >= fromUnixTimestamp64Milli({budgetFloor:Int64})";
    const floorPredicate =
      shape.movedBoundaryPredicates.length > 0
        ? `(${shape.movedBoundaryPredicates.join(" OR ")} OR (ScopeId NOT IN {flooredBuckets:Array(String)} AND ${templateFloor}))`
        : templateFloor;

    const spentByBucket = new Map<string, string>();
    for (const row of await this.readFlooredBucketSpend({
      client,
      shape,
      budgetId: budget.id,
      floorPredicate,
    })) {
      spentByBucket.set(row.ScopeId, row.SpentNanoUSD);
    }
    return spentByBucket;
  }

  /**
   * Per-bucket spend straight off the ledger, bounded by whatever floor
   * predicate the caller built. `FINAL` collapses a replayed request to the
   * one row the ReplacingMergeTree will eventually keep.
   */
  private async readFlooredBucketSpend(args: {
    client: ClickHouseClientFor;
    shape: BucketQueryShape;
    floorPredicate: string;
    budgetId: string;
  }): Promise<BucketSpendRow[]> {
    const { client, shape } = args;
    try {
      const result = await client.query({
        query: `
          SELECT
            ScopeId,
            toString(sum(AmountNanoUSD)) AS SpentNanoUSD
          FROM ${EVENTS_TABLE} FINAL
          WHERE TenantId IN (${shape.tenantPlaceholders})
            AND Scope = {scope:String}
            AND Window = {window:String}
            AND Status = 'success'
            AND ${shape.bucketFilter}
            AND ${args.floorPredicate}
          GROUP BY ScopeId
        `,
        query_params: shape.params,
        format: "JSONEachRow",
        tenantIds: shape.tenantIds,
      });
      return (await result.json()) as BucketSpendRow[];
    } catch (error) {
      logger.warn(
        { tenantIds: shape.tenantIds, budgetId: args.budgetId, error },
        "failed to read boundary-floored gateway budget bucket spend",
      );
      throw error;
    }
  }

  /**
   * One bucket's successful spend per model since the target's floor, straight off the ledger.
   * The inner read keeps one row per request, so a replayed request is counted once; the floor
   * prunes partitions as `readFlooredTargetSpend` does.
   */
  async findModelSpendForTarget({
    tenantIds,
    target,
  }: {
    tenantIds: string[];
    target: BudgetSpendTarget & { periodFloorMs: number };
  }): Promise<ModelSpend[]> {
    if (tenantIds.length === 0) return [];
    const params: Record<string, string | number> = {
      ...GatewayBudgetClickHouseRepository.tenantParams(tenantIds),
      sep: PROVIDER_BUCKET_SEPARATOR,
      budgetId: target.budgetId,
      scope: GatewayBudgetClickHouseRepository.scopeToClickHouse(target.scope),
      scopeId: target.scopeId,
      window: GatewayBudgetClickHouseRepository.windowToClickHouse(target.window),
      floor: target.periodFloorMs,
    };
    if (target.bucketSuffix) params.suffix = target.bucketSuffix;
    const bucket = GatewayBudgetClickHouseRepository.bucketMatchSql({
      target,
      budgetIdParam: "budgetId",
      scopeIdParam: "scopeId",
      suffixParam: "suffix",
    });
    try {
      const client = await this.resolveClient(tenantIds[0]!);
      const result = await client.query({
        query: `
          SELECT
            RequestModel AS Model,
            toString(sum(RequestAmountNanoUSD)) AS SpentNanoUSD
          FROM (
            SELECT
              GatewayRequestId,
              any(Model) AS RequestModel,
              any(AmountNanoUSD) AS RequestAmountNanoUSD
            FROM ${EVENTS_TABLE} FINAL
            WHERE TenantId IN (${GatewayBudgetClickHouseRepository.tenantPlaceholders(tenantIds)})
              AND Status = 'success'
              AND Scope = {scope:String}
              AND ${bucket}
              AND Window = {window:String}
              AND OccurredAt >= fromUnixTimestamp64Milli({floor:Int64})
            GROUP BY GatewayRequestId
          )
          GROUP BY Model
        `,
        query_params: params,
        format: "JSONEachRow",
        tenantIds,
      });
      const rows = (await result.json()) as { Model: string; SpentNanoUSD: string }[];
      return rows.map((row) => ({
        model: row.Model,
        spentNanoUsd: BigInt(row.SpentNanoUSD || "0"),
      }));
    } catch (error) {
      logger.warn(
        { tenantIds, budgetId: target.budgetId, error },
        "failed to read gateway budget bucket spend by model",
      );
      throw error;
    }
  }

  /**
   * Most recent ledger events for one budget, ordered by `OccurredAt` descending. Backs the
   * budget detail page's recent-activity panel.
   */
  async recentEventsForBudget(
    tenantIds: string[],
    budgetId: string,
    limit = 20,
  ): Promise<LedgerEventRow[]> {
    if (tenantIds.length === 0) return [];
    const params: Record<string, string | number> = {
      budgetId,
      limit,
      since: nowInstant().epochMilliseconds - RECENT_EVENTS_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
    };
    const boundTenantPlaceholders = tenantIds
      .map((id, i) => {
        params[`tenant${i}`] = id;
        return `{tenant${i}:String}`;
      })
      .join(",");
    // Any tenant resolves the client — the events table is a single
    // physical table; `resolveClient` only differs by project for routing.
    const client = await this.resolveClient(tenantIds[0]!);
    const result = await client.query({
      query: `
        SELECT
          GatewayRequestId AS id,
          BudgetId AS budgetId,
          VirtualKeyId AS virtualKeyId,
          toString(AmountNanoUSD) AS amountNanoUsd,
          Model AS model,
          ProviderSlot AS providerSlot,
          TokensInput AS tokensInput,
          TokensOutput AS tokensOutput,
          DurationMS AS durationMs,
          Status AS status,
          toUnixTimestamp64Milli(OccurredAt) AS occurredAtMs
        FROM ${EVENTS_TABLE}
        WHERE TenantId IN (${boundTenantPlaceholders})
          AND BudgetId = {budgetId:String}
          AND OccurredAt >= fromUnixTimestamp64Milli({since:Int64})
        ORDER BY OccurredAt DESC
        LIMIT {limit:UInt32}
      `,
      query_params: params,
      format: "JSONEachRow",
      tenantIds,
    });
    type Row = Omit<LedgerEventRow, "occurredAt" | "status" | "amountUsd"> & {
      amountNanoUsd: string;
      occurredAtMs: string;
      status: string;
    };
    const rows = (await result.json()) as Row[];
    return rows.map((row) => GatewayBudgetClickHouseRepository.toLedgerEventRow(row));
  }

  /**
   * Namespaces a restatement key inside the `GatewayRequestId` column.
   */
  private static pulledRequestId(restatementKey: string): string {
    return `${PULLED_USAGE_SCOPE}:${restatementKey}`;
  }

  /** The `TenantId IN (...)` placeholder list a read across tenants binds. */
  private static tenantPlaceholders(tenantIds: string[]): string {
    return tenantIds.map((_, i) => `{tenant${i}:String}`).join(",");
  }

  /** The parameters `tenantPlaceholders` refers to. */
  private static tenantParams(tenantIds: string[]): Record<string, string> {
    const params: Record<string, string> = {};
    for (let i = 0; i < tenantIds.length; i++) {
      params[`tenant${i}`] = tenantIds[i]!;
    }
    return params;
  }

  private static bucketQueryShape(args: {
    budget: GatewayBudgetSpendRecord;
    tenantIds: string[];
    boundaries: BudgetBucketBoundary[];
    now: Instant;
  }): BucketQueryShape {
    const { budget, tenantIds, boundaries, now } = args;
    const params: Record<string, string | number | string[]> = {
      budgetId: budget.id,
      scope: GatewayBudgetClickHouseRepository.scopeToClickHouse(budget.scopeType),
      window: GatewayBudgetClickHouseRepository.windowToClickHouse(budget.window),
      prefix: `${budget.scopeId}:`,
      sep: PROVIDER_BUCKET_SEPARATOR,
      ...GatewayBudgetClickHouseRepository.tenantParams(tenantIds),
    };

    // A provider-filtered template writes only buckets carrying its own
    // suffix and an unfiltered one only buckets carrying none, so neither
    // ever reports the other's spend as its own.
    let providerGuard: string;
    if (budget.providerKey) {
      params.providerSuffix = `${PROVIDER_BUCKET_SEPARATOR}${budget.providerKey}`;
      providerGuard = "endsWith(ScopeId, {providerSuffix:String})";
    } else {
      providerGuard = "position(ScopeId, {sep:String}) = 0";
    }

    // A bucket whose boundary moved reads from that boundary, or from the
    // template's own floor when the template was reset more recently.
    const movedBoundaryPredicates = boundaries.map((b, i) => {
      params[`fbucket${i}`] = b.bucketScopeId;
      params[`ffloor${i}`] =
        computeBucketPeriodFloorMs(budget, b.periodStartedAt, now) ??
        b.periodStartedAt.epochMilliseconds;
      return `(ScopeId = {fbucket${i}:String} AND OccurredAt >= fromUnixTimestamp64Milli({ffloor${i}:Int64}))`;
    });
    params.flooredBuckets = boundaries.map((b) => b.bucketScopeId);

    const budgetFloorMs = computeBudgetPeriodFloorMs(budget, now);
    if (budgetFloorMs !== undefined) params.budgetFloor = budgetFloorMs;

    return {
      params,
      tenantIds,
      tenantPlaceholders: GatewayBudgetClickHouseRepository.tenantPlaceholders(tenantIds),
      // BudgetId first: a bucket is identified by its scope key, but a scope
      // key does not identify a budget. Two templates anchored on the same
      // key write into the same bucket ids, and without this the read would
      // sum both templates' rows into each one's breakdown.
      bucketFilter: `BudgetId = {budgetId:String} AND startsWith(ScopeId, {prefix:String}) AND ${providerGuard}`,
      movedBoundaryPredicates,
      movedBoundaryBuckets: boundaries.map((b) => b.bucketScopeId),
      budgetFloorMs,
    };
  }

  /**
   * The SQL predicate for "this row belongs to this target": the target's budget, in one bucket
   * or every bucket under the anchor carrying its provider suffix. An unfiltered target matches
   * only buckets with no suffix, so it never absorbs a filtered sibling's spend.
   */
  private static bucketMatchSql({
    target,
    budgetIdParam,
    scopeIdParam,
    suffixParam,
  }: {
    target: BudgetSpendTarget;
    budgetIdParam: string;
    scopeIdParam: string;
    suffixParam: string;
  }): string {
    const budget = `BudgetId = {${budgetIdParam}:String}`;
    if (target.match !== "prefix") {
      return `${budget} AND ScopeId = {${scopeIdParam}:String}`;
    }
    const anchored = `${budget} AND startsWith(ScopeId, {${scopeIdParam}:String})`;
    return target.bucketSuffix
      ? `${anchored} AND endsWith(ScopeId, {${suffixParam}:String})`
      : `${anchored} AND position(ScopeId, {sep:String}) = 0`;
  }

  /**
   * One conditional sum per floored target, aliased `T<i>`, with the parameters
   * it binds. Conditioned per target rather than per bucket so two budgets
   * sharing a bucket with different boundaries each get their own total.
   */
  private static flooredTargetSums(targets: BudgetSpendTarget[]): {
    sql: string;
    params: Record<string, string | number>;
  } {
    const params: Record<string, string | number> = {
      sep: PROVIDER_BUCKET_SEPARATOR,
    };
    const sums = targets.map((t, i) => {
      params[`fbudgetId${i}`] = t.budgetId;
      params[`fscope${i}`] = GatewayBudgetClickHouseRepository.scopeToClickHouse(t.scope);
      params[`fscopeId${i}`] = t.scopeId;
      params[`fwindow${i}`] = GatewayBudgetClickHouseRepository.windowToClickHouse(t.window);
      params[`ffloor${i}`] = t.periodFloorMs!;
      if (t.match === "prefix" && t.bucketSuffix) {
        params[`fsuffix${i}`] = t.bucketSuffix;
      }
      const bucket = GatewayBudgetClickHouseRepository.bucketMatchSql({
        target: t,
        budgetIdParam: `fbudgetId${i}`,
        scopeIdParam: `fscopeId${i}`,
        suffixParam: `fsuffix${i}`,
      });
      return `toString(sumIf(AmountNanoUSD, Scope = {fscope${i}:String} AND ${bucket} AND Window = {fwindow${i}:String} AND OccurredAt >= fromUnixTimestamp64Milli({ffloor${i}:Int64}))) AS T${i}`;
    });
    return { sql: sums.join(",\n              "), params };
  }

  /**
   * The `WHERE` term selecting every target's buckets in one rollup read, with
   * the parameters it binds. Targets are OR-ed together so a single round-trip
   * answers a whole window.
   */
  private static rollupScopeFilter(targets: BudgetSpendTarget[]): {
    sql: string;
    params: Record<string, string | number>;
  } {
    const params: Record<string, string | number> = {
      sep: PROVIDER_BUCKET_SEPARATOR,
    };
    const terms = targets.map((t, i) => {
      params[`budgetId${i}`] = t.budgetId;
      params[`scope${i}`] = GatewayBudgetClickHouseRepository.scopeToClickHouse(t.scope);
      params[`scopeId${i}`] = t.scopeId;
      if (t.bucketSuffix) params[`suffix${i}`] = t.bucketSuffix;
      const bucket = GatewayBudgetClickHouseRepository.bucketMatchSql({
        target: t,
        budgetIdParam: `budgetId${i}`,
        scopeIdParam: `scopeId${i}`,
        suffixParam: `suffix${i}`,
      });
      return `(Scope = {scope${i}:String} AND ${bucket})`;
    });
    return { sql: terms.join(" OR "), params };
  }

  /**
   * The targets still sitting on their calendar boundary, grouped by window.
   * The rollup is keyed by period, so one round-trip answers every target that
   * shares a window.
   */
  private static targetsByWindow(
    targets: BudgetSpendTarget[],
  ): Map<GatewayBudgetWindow, BudgetSpendTarget[]> {
    const byWindow = new Map<GatewayBudgetWindow, BudgetSpendTarget[]>();
    for (const t of targets) {
      if (t.periodFloorMs !== undefined) continue;
      const list = byWindow.get(t.window) ?? [];
      list.push(t);
      byWindow.set(t.window, list);
    }
    return byWindow;
  }

  /** Whether a rollup row is one of this target's buckets. Mirrors `bucketMatchSql`. */
  private static rollupRowMatchesTarget(
    row: RollupScopeRow,
    target: BudgetSpendTarget,
    scope: string,
  ): boolean {
    if (row.BudgetId !== target.budgetId) return false;
    if (row.Scope !== scope) return false;
    if (target.match !== "prefix") return row.ScopeId === target.scopeId;
    if (!row.ScopeId.startsWith(target.scopeId)) return false;
    return target.bucketSuffix
      ? row.ScopeId.endsWith(target.bucketSuffix)
      : !row.ScopeId.includes(PROVIDER_BUCKET_SEPARATOR);
  }

  /**
   * What one target's buckets total in a rollup result. The query asks for every
   * target in the window at once, so the rows come back mixed and each target
   * picks out its own.
   */
  private static sumRollupRowsForTarget(rows: RollupScopeRow[], target: BudgetSpendTarget): bigint {
    const scope = GatewayBudgetClickHouseRepository.scopeToClickHouse(target.scope);
    return rows
      .filter((r) => GatewayBudgetClickHouseRepository.rollupRowMatchesTarget(r, target, scope))
      .reduce((sum, r) => sum + BigInt(r.SpentNanoUSD || "0"), 0n);
  }

  /** One exact total, in both units the surface publishes. */
  private static spentFromNano(nano: bigint | string): {
    spentNanoUsd: number;
    spentUsd: string;
  } {
    const exact = typeof nano === "bigint" ? nano : BigInt(nano || "0");
    return {
      spentNanoUsd: parseSummedNanoUsd(exact),
      spentUsd: nanoUsdToDecimalString(exact),
    };
  }

  private static toLedgerEventRow(r: {
    id: string;
    budgetId: string;
    virtualKeyId: string;
    amountNanoUsd: string;
    model: string;
    providerSlot: string | null;
    tokensInput: number;
    tokensOutput: number;
    durationMs: number | null;
    status: string;
    occurredAtMs: string;
  }): LedgerEventRow {
    return {
      id: r.id,
      budgetId: r.budgetId,
      virtualKeyId: r.virtualKeyId,
      // Rendered from the integer, so a single debit shown next to the request
      // that caused it is the amount that request was actually priced at.
      amountUsd: nanoUsdToDecimalString(BigInt(r.amountNanoUsd || "0")),
      model: r.model,
      providerSlot: r.providerSlot && r.providerSlot !== "" ? r.providerSlot : null,
      tokensInput: Number(r.tokensInput),
      tokensOutput: Number(r.tokensOutput),
      durationMs:
        r.durationMs === null || r.durationMs === undefined || Number(r.durationMs) === 0
          ? null
          : Number(r.durationMs),
      status: GatewayBudgetClickHouseRepository.ledgerStatusFromCH(r.status),
      occurredAt: Temporal.Instant.fromEpochMilliseconds(Number(r.occurredAtMs)),
    };
  }

  private static ledgerStatusFromCH(raw: string): GatewayBudgetLedgerStatus {
    switch (raw.toLowerCase()) {
      case "success":
        return "SUCCESS";
      case "provider_error":
        return "PROVIDER_ERROR";
      case "blocked_by_guardrail":
        return "BLOCKED_BY_GUARDRAIL";
      case "cancelled":
        return "CANCELLED";
      default:
        return "SUCCESS";
    }
  }

  /**
   * Accept either raw budget rows (list views, which have no request
   * context) or explicit bucket targets (request paths, which do).
   */
  private static toSpendTargets(
    input: GatewayBudgetResource[] | BudgetSpendTarget[],
    now: Instant,
  ): BudgetSpendTarget[] {
    if (input.length === 0) return [];
    const first = input[0]!;
    return "budgetId" in first
      ? (input as BudgetSpendTarget[])
      : budgetSpendTargetsFor({
          budgets: input as GatewayBudgetResource[],
          now,
        });
  }

  private static scopeToClickHouse(scope: GatewayLedgerScope): string {
    switch (scope) {
      case "ORGANIZATION":
        return "org";
      case "TEAM":
        return "team";
      case "PROJECT":
        return "project";
      case "VIRTUAL_KEY":
        return "virtual_key";
      case "PRINCIPAL":
        return "principal";
      case "GROUP":
        return "group";
      case "ATTRIBUTED_USER":
        return "attributed_user";
      case "ONLINE_EVALUATION":
        return "online_evaluation";
    }
  }

  private static windowToClickHouse(window: GatewayBudgetWindow): string {
    return window.toString();
  }
}
