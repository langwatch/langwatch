import {
  type PiiRedactionUsageBillingFact,
  type PiiRedactionUsageBillingRead,
  usageBillingFactWins,
} from "../../rules/pii-strict-free-allowance.rules.ts";
import type { PiiRedactionUsageBillingRepository } from "../pii-redaction-usage-billing.repository.ts";

/** The memory twin of `PrismaPiiRedactionUsageBillingRepository`. */
export class MemoryPiiRedactionUsageBillingRepository implements PiiRedactionUsageBillingRepository {
  private readonly rows = new Map<string, PiiRedactionUsageBillingFact>();

  static create(): MemoryPiiRedactionUsageBillingRepository {
    return new MemoryPiiRedactionUsageBillingRepository();
  }

  private constructor() {}

  async getUsageBilling({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<PiiRedactionUsageBillingRead> {
    const row = this.rows.get(organizationId);
    if (!row) return { outcome: "never_folded" };
    return { outcome: "folded", usageBilled: row.usageBilled, paidPlan: row.paidPlan };
  }

  async upsert({
    organizationId,
    ...incoming
  }: { organizationId: string } & PiiRedactionUsageBillingFact): Promise<void> {
    const held = this.rows.get(organizationId) ?? null;
    if (usageBillingFactWins({ held, incoming })) this.rows.set(organizationId, incoming);
  }
}
