import { PII_REDACTION_REQUEST_TYPE } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { GatewayPiiRedactionSpendDay } from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";
import { z } from "zod";

import { summedPiiLedgerDays } from "../../rules/gateway-pii-redaction-ledger.rules.ts";
import { isServedHere, servedAmong } from "../../rules/gateway-served-organizations.rules.ts";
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
  ): ClickHouseGatewayPiiRedactionLedgerRepository {
    return new ClickHouseGatewayPiiRedactionLedgerRepository(resolveInstances);
  }

  private constructor(private readonly resolveInstances: GatewayClickHouseInstanceResolver) {
    super();
  }

  async findDays(input: { fromMs: number; toMs: number }): Promise<GatewayPiiRedactionLedgerRead> {
    if (input.toMs <= input.fromMs) return { days: [], unreadServers: 0 };
    const instances = await this.resolveInstances();
    const results = await Promise.allSettled(
      instances.map(async (instance) => {
        const signal = AbortSignal.timeout(SERVER_READ_ABORT_MS);
        const found = await readDays({ client: instance.client, ...input, signal });
        const served = await servedAmong({
          ...instance,
          organizationIds: () => [...new Set(found.map(({ organizationId }) => organizationId))],
        });
        return found.filter(({ organizationId }) => isServedHere({ served, organizationId }));
      }),
    );
    const days: GatewayPiiRedactionSpendDay[] = [];
    let unreadServers = 0;
    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        days.push(...result.value);
        return;
      }
      unreadServers += 1;
      logger.warn(
        { target: instances[index]?.target, errorName: errorNameOf(result.reason) },
        "PII redaction ledger read could not read one ClickHouse server",
      );
    });
    return { days: summedPiiLedgerDays(days), unreadServers };
  }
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
