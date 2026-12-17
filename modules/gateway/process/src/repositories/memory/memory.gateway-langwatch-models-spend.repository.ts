import { utcDayOf } from "@langwatch/gateway-contract";

import {
  groupedLedgerRows,
  LANGWATCH_MODELS_REQUEST_TYPES,
} from "../../rules/gateway-langwatch-models-spend.rules.ts";
import {
  GatewayLangWatchModelsSpendRepository,
  type LangWatchModelsSpendGroup,
} from "../gateway-langwatch-models-spend.repository.ts";
import type { MemoryGatewaySpendEventsRepository } from "./memory.gateway-spend-events.repository.ts";

/** The Models Usage read off the memory spend record: confirmed rows at their latest version. */
export class MemoryGatewayLangWatchModelsSpendRepository extends GatewayLangWatchModelsSpendRepository {
  static create(
    spendEvents: MemoryGatewaySpendEventsRepository,
  ): MemoryGatewayLangWatchModelsSpendRepository {
    return new MemoryGatewayLangWatchModelsSpendRepository(spendEvents);
  }

  private constructor(private readonly spendEvents: MemoryGatewaySpendEventsRepository) {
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
    const tenants = new Set(tenantIds);
    const rows = this.spendEvents
      .latestRows()
      .filter((row) => {
        const at = row.occurredAt.epochMilliseconds;
        return (
          tenants.has(row.tenantId) &&
          row.status === "confirmed" &&
          LANGWATCH_MODELS_REQUEST_TYPES.includes(row.requestType) &&
          at >= fromMs &&
          at < toMs
        );
      })
      .map((row) => ({
        day: utcDayOf(row.occurredAt.epochMilliseconds),
        model: row.model,
        requestType: row.requestType,
        projectId: row.tenantId,
        inputTokens: row.tokensInput,
        costNanoUsd: row.costNanoUsd,
        metadata: row.metadata,
      }));
    return groupedLedgerRows(rows);
  }
}
