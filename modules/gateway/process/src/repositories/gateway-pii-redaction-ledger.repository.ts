/**
 * The staff read of the PII redaction model's ledger rows (ADR-201, ADR-202): every
 * organization's confirmed `pii_redaction` rows on `gateway_spend`, summed per UTC day.
 */
import type { GatewayPiiRedactionSpendDay } from "@langwatch/gateway-contract";

export type GatewayPiiRedactionLedgerRead = {
  days: GatewayPiiRedactionSpendDay[];
  /** Servers that could not be read; their organizations are missing from `days`. */
  unreadServers: number;
};

export abstract class GatewayPiiRedactionLedgerRepository {
  /** Rows that occurred in `[fromMs, toMs)`, per UTC day and organization. */
  abstract findDays(input: {
    fromMs: number;
    toMs: number;
  }): Promise<GatewayPiiRedactionLedgerRead>;
}
