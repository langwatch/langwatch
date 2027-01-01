import { PrismaRepository } from "@langwatch/prisma-client";
import { Temporal, toDate } from "@langwatch/time";

import type {
  PiiRedactionUsageBillingFact,
  PiiRedactionUsageBillingRead,
} from "../../rules/pii-strict-free-allowance.rules.ts";
import type { PiiRedactionUsageBillingRepository } from "../pii-redaction-usage-billing.repository.ts";

/**
 * data-privacy's usage-billed copy over Postgres; every query names the organization. The update's
 * condition is `usageBillingFactWins` in SQL, so two folds racing on one row cannot both land.
 */
export class PrismaPiiRedactionUsageBillingRepository
  extends PrismaRepository.for("PiiRedactionUsageBilling")
  implements PiiRedactionUsageBillingRepository
{
  static readonly create = this.factory(
    (prisma) => new PrismaPiiRedactionUsageBillingRepository(prisma),
  );

  async getUsageBilling({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<PiiRedactionUsageBillingRead> {
    const row = await this.prisma.piiRedactionUsageBilling.findUnique({
      where: { organizationId },
      select: { usageBilled: true, paidPlan: true },
    });
    if (!row) return { outcome: "never_folded" };
    return { outcome: "folded", usageBilled: row.usageBilled, paidPlan: row.paidPlan };
  }

  async upsert({
    organizationId,
    usageBilled,
    paidPlan,
    occurredAtMs,
    fromCatchUp,
  }: { organizationId: string } & PiiRedactionUsageBillingFact): Promise<void> {
    const occurredAt = toDate(Temporal.Instant.fromEpochMilliseconds(occurredAtMs));
    const fact = { usageBilled, paidPlan, occurredAt, fromCatchUp };
    const created = await this.prisma.piiRedactionUsageBilling.createMany({
      data: [{ organizationId, ...fact }],
      skipDuplicates: true,
    });
    if (created.count > 0) return;
    await this.prisma.piiRedactionUsageBilling.updateMany({
      where: {
        organizationId,
        OR: [
          { occurredAt: { lt: occurredAt } },
          // A tie goes to a real fact over a catch-up; never the other way.
          ...(fromCatchUp ? [] : [{ occurredAt, fromCatchUp: true }]),
        ],
      },
      data: fact,
    });
  }
}
