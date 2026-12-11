/**
 * The staff read of every organization's PII redaction model batches per UTC day, from the
 * confirmed `pii_redaction` ledger rows (ADR-201, ADR-202 platform functions).
 * Spec: modules/staff-access/specs/staff-access-functions-platform.feature
 */
import type {
  GatewayPiiRedactionLedgerRead,
  GatewayPiiRedactionLedgerRepository,
} from "../../../repositories/gateway-pii-redaction-ledger.repository.ts";

export class GatewayPiiRedactionLedgerService {
  private constructor(private readonly repository: GatewayPiiRedactionLedgerRepository) {}

  static create(repository: GatewayPiiRedactionLedgerRepository): GatewayPiiRedactionLedgerService {
    return new GatewayPiiRedactionLedgerService(repository);
  }

  /** An empty range reads nothing; the caller bounds how long a range may be. */
  async findDays({
    fromMs,
    toMs,
  }: {
    fromMs: number;
    toMs: number;
  }): Promise<GatewayPiiRedactionLedgerRead> {
    if (toMs <= fromMs) return { days: [], unreadServers: 0 };
    return this.repository.findDays({ fromMs, toMs });
  }
}
