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
 * settlement sweep: one unreachable private server is counted, never fails the read.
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
      instances.map(({ client }) => readDays({ client, ...input })),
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
}: {
  client: GatewayClickHouseClient;
  fromMs: number;
  toMs: number;
}): Promise<GatewayPiiRedactionSpendDay[]> {
  const result = await client.query({
    query: `
      SELECT
        toUnixTimestamp(toStartOfDay(OccurredAt, 'UTC')) * 1000 AS Day,
        OrganizationId,
        count() AS Batches,
        sum(JSONExtractUInt(Metadata, 'pii_redaction', 'texts')) AS Texts,
        sum(JSONExtractUInt(Metadata, 'pii_redaction', 'characters')) AS Characters,
        sumIf(JSONExtractUInt(Metadata, 'pii_redaction', 'characters'), CostNanoUSD = 0)
          AS FreeCharacters,
        sum(CostNanoUSD) AS PriceNanoUsd,
        sum(JSONExtractFloat(Metadata, 'pii_redaction', 'cost_usd')) AS CostUsd
      FROM gateway_spend FINAL
      WHERE OccurredAt >= fromUnixTimestamp64Milli({fromMs:Int64})
        AND OccurredAt < fromUnixTimestamp64Milli({toMs:Int64})
        AND RequestType = {requestType:String}
        AND Status = 'confirmed'
      GROUP BY Day, OrganizationId
    `,
    query_params: { fromMs, toMs, requestType: PII_REDACTION_REQUEST_TYPE },
    format: "JSONEachRow",
    // A staff read of every organization's PII model spend at once (ADR-202 platform functions):
    // sums per organization and day, no row content.
    SKIP_TENANT_CHECK: true,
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
