import { PII_REDACTION_REQUEST_TYPE } from "@langwatch/data-privacy-contract/pii-redaction-spend";

import {
  piiLedgerDayOf,
  summedPiiLedgerDays,
} from "../../rules/gateway-pii-redaction-ledger.rules.ts";
import {
  type GatewayPiiRedactionLedgerRead,
  GatewayPiiRedactionLedgerRepository,
} from "../gateway-pii-redaction-ledger.repository.ts";
import type { MemoryGatewaySpendEventsRepository } from "./memory.gateway-spend-events.repository.ts";

/** The PII redaction ledger read off the memory spend record. */
export class MemoryGatewayPiiRedactionLedgerRepository extends GatewayPiiRedactionLedgerRepository {
  static create(
    spendEvents: MemoryGatewaySpendEventsRepository,
  ): MemoryGatewayPiiRedactionLedgerRepository {
    return new MemoryGatewayPiiRedactionLedgerRepository(spendEvents);
  }

  private constructor(private readonly spendEvents: MemoryGatewaySpendEventsRepository) {
    super();
  }

  async findDays({
    fromMs,
    toMs,
  }: {
    fromMs: number;
    toMs: number;
  }): Promise<GatewayPiiRedactionLedgerRead> {
    const rows = this.spendEvents
      .latestRows()
      .filter((row) => {
        const at = row.occurredAt.epochMilliseconds;
        return (
          row.requestType === PII_REDACTION_REQUEST_TYPE &&
          row.status === "confirmed" &&
          at >= fromMs &&
          at < toMs
        );
      })
      .map((row) =>
        piiLedgerDayOf({
          organizationId: row.organizationId,
          occurredAtMs: row.occurredAt.epochMilliseconds,
          priceNanoUsd: row.costNanoUsd,
          metadata: row.metadata,
        }),
      );
    return { days: summedPiiLedgerDays(rows), unreadServers: 0 };
  }
}
