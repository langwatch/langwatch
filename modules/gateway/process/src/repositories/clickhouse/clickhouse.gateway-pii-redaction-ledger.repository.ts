import { type ClickHouseServingServer, isServedBy } from "@langwatch/clickhouse-client";
import { PII_REDACTION_REQUEST_TYPE } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { GatewayPiiRedactionSpendDay } from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";
import { z } from "zod";

import { summedPiiLedgerDays } from "../../rules/gateway-pii-redaction-ledger.rules.ts";
import {
  type GatewayPiiRedactionLedgerRead,
  GatewayPiiRedactionLedgerRepository,
} from "../gateway-pii-redaction-ledger.repository.ts";
import type { GatewayClickHouseInstanceResolver } from "./clickhouse.gateway-open-admissions-sweep.repository.ts";
import type { GatewayClickHouseClient } from "./clickhouse.gateway-session.store.ts";

const logger = createLogger("langwatch:gateway:pii-redaction-ledger");

const NANO_USD_PER_USD = 1_000_000_000;
/** Each server's read is bounded well under the 120 s an ops call may take end to end. */
const SERVER_READ_MAX_EXECUTION_SECONDS = 45;
/** Abandons a server that never answers (retries included), a little after its own limit. */
const SERVER_READ_ABORT_MS = 50_000;
/** How long the lookup of the serving servers, which reads Postgres, may take after the reads. */
const SERVING_SERVERS_WAIT_MS = 15_000;

/** The server that serves each organization now; one it leaves out counts where it is stored. */
type ServingServersOf = (
  organizationIds: Iterable<string>,
) => Promise<ReadonlyMap<string, ClickHouseServingServer>>;

type ServerDays = { url: string | undefined; days: GatewayPiiRedactionSpendDay[] };

const count = z.union([z.string(), z.number()]).transform(Number);
const dayRowsSchema = z.array(
  z.object({
    Day: count,
    OrganizationId: z.string(),
    Batches: count,
    Texts: count,
    Characters: count,
    FreeCharacters: count,
    PriceNanoUsd: count,
    CostUsd: count,
  }),
);

/**
 * The read over `gateway_spend` on every ClickHouse server, settled per server like the
 * settlement sweep: one unreachable private server is counted, never fails the read. Each
 * organization counts on the server that serves it, never a copy it left behind by moving.
 */
export class ClickHouseGatewayPiiRedactionLedgerRepository extends GatewayPiiRedactionLedgerRepository {
  static create(
    resolveInstances: GatewayClickHouseInstanceResolver,
    servingServersOf: ServingServersOf = async () => new Map(),
    moveMark: () => string | null = () => "",
  ): ClickHouseGatewayPiiRedactionLedgerRepository {
    return new ClickHouseGatewayPiiRedactionLedgerRepository(
      resolveInstances,
      servingServersOf,
      moveMark,
    );
  }

  private constructor(
    private readonly resolveInstances: GatewayClickHouseInstanceResolver,
    private readonly servingServersOf: ServingServersOf,
    /** The same before and after a read that no move of organizations fell into. */
    private readonly moveMark: () => string | null,
  ) {
    super();
  }

  async findDays(input: { fromMs: number; toMs: number }): Promise<GatewayPiiRedactionLedgerRead> {
    if (input.toMs <= input.fromMs) return { days: [], unreadServers: 0 };
    const markBefore = this.moveMark();
    const instances = await this.resolveInstances();
    const results = await Promise.allSettled(
      instances.map(async ({ client, url }) => ({
        url,
        days: await readDays({
          client,
          ...input,
          signal: AbortSignal.timeout(SERVER_READ_ABORT_MS),
        }),
      })),
    );
    const read: ServerDays[] = [];
    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        read.push(result.value);
        return;
      }
      logger.warn(
        { target: instances[index]?.target, errorName: errorNameOf(result.reason) },
        "PII redaction ledger read could not read one ClickHouse server",
      );
    });
    const { days, unreadServers } = await this.servedDays(read);
    // An organization that switched servers between two of the reads may be in neither.
    const isUnmoved = markBefore !== null && this.moveMark() === markBefore;
    return {
      days: summedPiiLedgerDays(days),
      unreadServers: instances.length - read.length + unreadServers + (isUnmoved ? 0 : 1),
    };
  }

  /**
   * Each organization's days from the server that serves it. That is asked once, after every read,
   * so one that moves meanwhile still counts once. Without an answer no server's rows can count.
   */
  private async servedDays(read: readonly ServerDays[]): Promise<GatewayPiiRedactionLedgerRead> {
    const found = read.flatMap(({ days }) => days.map(({ organizationId }) => organizationId));
    try {
      const serving = await withinMs({
        ms: SERVING_SERVERS_WAIT_MS,
        run: this.servingServersOf(new Set(found.filter((id) => id !== ""))),
      });
      const isAnyUnavailable = [...serving.values()].some(({ kind }) => kind === "unavailable");
      return {
        days: read.flatMap(({ url, days }) =>
          days.filter(({ organizationId }) =>
            isServedBy({ server: serving.get(organizationId), url }),
          ),
        ),
        unreadServers: isAnyUnavailable ? 1 : 0,
      };
    } catch (error) {
      logger.warn(
        { errorName: errorNameOf(error) },
        "PII redaction ledger read could not tell which server serves its organizations",
      );
      return { days: [], unreadServers: read.length };
    }
  }
}

/** Rejects once `ms` passed: a lookup that hangs must not hold the rows that were read. */
async function withinMs<Result>({
  ms,
  run,
}: {
  ms: number;
  run: Promise<Result>;
}): Promise<Result> {
  const signal = AbortSignal.timeout(ms);
  const passed = new Promise<never>((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  return Promise.race([run, passed]);
}

async function readDays({
  client,
  fromMs,
  toMs,
  signal,
}: {
  client: GatewayClickHouseClient;
  fromMs: number;
  toMs: number;
  signal: AbortSignal;
}): Promise<GatewayPiiRedactionSpendDay[]> {
  const result = await client.query({
    // RequestType and OccurredAt never change between a request's versions, so they filter before
    // the argMax collapse (no FINAL, which merged the whole month for every tenant); Status is
    // judged on the newest version only.
    query: `
      SELECT
        toUnixTimestamp(toStartOfDay(__latest.1, 'UTC')) * 1000 AS Day,
        __latest.2 AS OrganizationId,
        count() AS Batches,
        sum(__latest.5) AS Texts,
        sum(__latest.6) AS Characters,
        sumIf(__latest.6, __latest.4 = 0) AS FreeCharacters,
        sum(__latest.4) AS PriceNanoUsd,
        sum(__latest.7) AS CostUsd
      FROM (
        SELECT argMax(__latest_row, __version) AS __latest
        FROM (
          SELECT
            TenantId,
            GatewayRequestId,
            EventTimestamp AS __version,
            tuple(
              OccurredAt,
              OrganizationId,
              Status,
              CostNanoUSD,
              JSONExtractUInt(Metadata, 'pii_redaction', 'texts'),
              JSONExtractUInt(Metadata, 'pii_redaction', 'characters'),
              JSONExtractFloat(Metadata, 'pii_redaction', 'cost_usd')
            ) AS __latest_row
          FROM gateway_spend
          WHERE OccurredAt >= fromUnixTimestamp64Milli({fromMs:Int64})
            AND OccurredAt < fromUnixTimestamp64Milli({toMs:Int64})
            AND RequestType = {requestType:String}
        )
        GROUP BY TenantId, GatewayRequestId
      )
      WHERE __latest.3 = 'confirmed'
      GROUP BY Day, OrganizationId
    `,
    query_params: { fromMs, toMs, requestType: PII_REDACTION_REQUEST_TYPE },
    format: "JSONEachRow",
    // A staff read of every organization's PII model spend at once (ADR-202 platform functions):
    // sums per organization and day, no row content.
    SKIP_TENANT_CHECK: true,
    clickhouse_settings: { max_execution_time: SERVER_READ_MAX_EXECUTION_SECONDS },
    signal,
  });
  return dayRowsSchema.parse(await result.json()).map((row) => ({
    day: row.Day,
    organizationId: row.OrganizationId,
    batches: row.Batches,
    texts: row.Texts,
    characters: row.Characters,
    freeCharacters: row.FreeCharacters,
    priceNanoUsd: row.PriceNanoUsd,
    costNanoUsd: Math.round(row.CostUsd * NANO_USD_PER_USD),
  }));
}

function errorNameOf(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
