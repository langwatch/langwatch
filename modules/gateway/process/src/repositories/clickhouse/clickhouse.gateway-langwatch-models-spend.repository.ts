import { INSTANT_EVAL_REQUEST_TYPE } from "@langwatch/instant-eval-judge-contract";
import { z } from "zod";

import { LANGWATCH_MODELS_REQUEST_TYPES } from "../../rules/gateway-langwatch-models-spend.rules.ts";
import {
  GatewayLangWatchModelsSpendRepository,
  type LangWatchModelsSpendGroup,
} from "../gateway-langwatch-models-spend.repository.ts";
import type { GatewayClickHouseResolver } from "./clickhouse.gateway-session.store.ts";

const TABLE = "gateway_spend";
/** The same deadline as the metered reads of the spend record. */
const READ_MAX_EXECUTION_SECONDS = 20;

const count = z.union([z.string(), z.number()]).transform(Number);
const groupRowsSchema = z.array(
  z.object({
    Day: z.string(),
    Model: z.string(),
    RequestType: z.string(),
    TenantId: z.string(),
    Calls: count,
    InputTokens: count,
    Characters: count,
    CostNanoUsd: z.union([z.string(), z.number()]).transform((value) => BigInt(value)),
  }),
);

/** The `TenantId IN (...)` list and its params: the guard wants one bound String per tenant. */
function tenantSet({ tenantIds }: { tenantIds: readonly string[] }) {
  return {
    placeholders: tenantIds.map((_, index) => `{tenant${index}:String}`).join(", "),
    params: Object.fromEntries(tenantIds.map((id, index) => [`tenant${index}`, id])),
  };
}

/**
 * Billing's own filter, so the two sums agree: confirmed rows only, each request at its latest
 * version (`FINAL`), the same request types, summed on `CostNanoUSD`. The tenant guard is on: the
 * client is resolved by tenant and the statement names every project it reads.
 */
export class ClickHouseGatewayLangWatchModelsSpendRepository extends GatewayLangWatchModelsSpendRepository {
  static create(
    resolveClient: GatewayClickHouseResolver,
  ): ClickHouseGatewayLangWatchModelsSpendRepository {
    return new ClickHouseGatewayLangWatchModelsSpendRepository(resolveClient);
  }

  private constructor(private readonly resolveClient: GatewayClickHouseResolver) {
    super();
  }

  async findGroups({
    tenantIds,
    fromMs,
    toMs,
  }: {
    tenantIds: readonly string[];
    fromMs: number;
    toMs: number;
  }): Promise<LangWatchModelsSpendGroup[]> {
    const [firstTenantId] = tenantIds;
    if (firstTenantId === undefined || toMs <= fromMs) return [];
    const client = await this.resolveClient(firstTenantId);
    const tenant = tenantSet({ tenantIds });
    const requestTypePlaceholders = LANGWATCH_MODELS_REQUEST_TYPES.map(
      (_, index) => `{requestType${index}:String}`,
    ).join(", ");
    const result = await client.query({
      query: `
        SELECT
          toString(toDate(OccurredAt, 'UTC')) AS Day,
          Model,
          RequestType,
          TenantId,
          sum(if(
            RequestType = {instantEvalType:String},
            greatest(1, JSONExtractUInt(Metadata, 'instant_eval', 'requests')),
            1
          )) AS Calls,
          sum(TokensInput) AS InputTokens,
          sum(JSONExtractUInt(Metadata, 'pii_redaction', 'characters')) AS Characters,
          toString(sum(CostNanoUSD)) AS CostNanoUsd
        FROM ${TABLE} FINAL
        WHERE TenantId IN (${tenant.placeholders})
          AND OccurredAt >= fromUnixTimestamp64Milli({fromMs:Int64})
          AND OccurredAt < fromUnixTimestamp64Milli({toMs:Int64})
          AND RequestType IN (${requestTypePlaceholders})
          AND Status = 'confirmed'
        GROUP BY Day, Model, RequestType, TenantId
        ORDER BY Day, Model, RequestType, TenantId
      `,
      query_params: {
        ...tenant.params,
        fromMs,
        toMs,
        instantEvalType: INSTANT_EVAL_REQUEST_TYPE,
        ...Object.fromEntries(
          LANGWATCH_MODELS_REQUEST_TYPES.map((type, index) => [`requestType${index}`, type]),
        ),
      },
      format: "JSONEachRow",
      tenantIds: [...tenantIds],
      clickhouse_settings: { max_execution_time: READ_MAX_EXECUTION_SECONDS },
    });
    return groupRowsSchema.parse(await result.json()).map((row) => ({
      day: row.Day,
      model: row.Model,
      requestType: row.RequestType,
      projectId: row.TenantId,
      calls: row.Calls,
      inputTokens: row.InputTokens,
      characters: row.Characters,
      costNanoUsd: row.CostNanoUsd,
    }));
  }
}
