import type { IdentityLatchRepository } from "../repositories/identity-latch.repository.ts";
import type { IdentityBackfillService } from "./identity-backfill.service.ts";
import type { CachedIdentityLatchService } from "./per-subject-cached-latch.service.ts";

/**
 * Taking one signed-in person on when they ask for something only identity can do, rather than
 * waiting for the runner: the runner's per-user backfill, whose own hold still keeps an unproven
 * account out (ADR-219 v3). Shaped as an SSO arrival's adoption (sso-arrival-adoption.service.ts).
 */
export class IdentityRequestedAdoptionService {
  static create({
    backfill,
    latch,
    latchCache,
  }: {
    /** Built over the read-your-writes ledger, so its proof sees this pass's fold. */
    backfill: Pick<IdentityBackfillService, "migrateUser">;
    latch: Pick<IdentityLatchRepository, "recordFinalized">;
    latchCache: Pick<CachedIdentityLatchService, "forget">;
  }): IdentityRequestedAdoptionService {
    return new IdentityRequestedAdoptionService(backfill, latch, latchCache);
  }

  private constructor(
    private readonly backfill: Pick<IdentityBackfillService, "migrateUser">,
    private readonly latch: Pick<IdentityLatchRepository, "recordFinalized">,
    private readonly latchCache: Pick<CachedIdentityLatchService, "forget">,
  ) {}

  /** Idempotent; an operator's pin still wins inside `recordFinalized`. */
  async adopt({ userId }: { userId: string }): Promise<void> {
    const outcome = await this.backfill.migrateUser({ userId });
    if (outcome.status !== "finalized") return;
    await this.latch.recordFinalized({ userId, report: outcome.report });
    this.latchCache.forget({ userId });
  }
}
