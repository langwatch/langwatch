/**
 * One account per inbox after the fact (ADR-221 v11): user's created fact settles the new
 * account's inbox against committed accounts; each refused account is organization's own fact,
 * then deactivated through user's API. Spec: specs/auth/sign-up-one-account-per-inbox.feature
 */
import { type LedgerActor, toLedgerActor } from "@langwatch/authorization";
import type { EventingCommandSender } from "@langwatch/eventing";
import { nowInstant } from "@langwatch/time";
import type { UserApi } from "@langwatch/user-contract";

import type { RefuseInboxClaimCommandData } from "../eventing/inbox-claim.events.ts";
import type { PlusAddressPolicyService } from "./plus-address-policy.service.ts";

type InboxClaimDependencies = Readonly<{
  policy: Pick<PlusAddressPolicyService, "findRefusedClaims">;
  users: Pick<UserApi, "findById" | "deactivate" | "recordDeactivated">;
}>;

type RefuseInboxClaimSender = Pick<EventingCommandSender<RefuseInboxClaimCommandData>, "send">;

/** Organization's own system principal: no person retires a refused account. */
const INBOX_CLAIM_ACTOR: LedgerActor = toLedgerActor({
  type: "system",
  name: "organizationService",
});

export class InboxClaimService {
  #sender: RefuseInboxClaimSender | undefined;

  private constructor(private readonly deps: InboxClaimDependencies) {}

  static create(deps: InboxClaimDependencies): InboxClaimService {
    return new InboxClaimService(deps);
  }

  /** The sender arrives once organization_inbox_claim registers, after construction. */
  connect(sender: RefuseInboxClaimSender): void {
    this.#sender = sender;
  }

  /** Records a refusal for each account the rule refuses on the new account's inbox. */
  async settle({ userId }: { userId: string }): Promise<void> {
    const refusals = await this.deps.policy.findRefusedClaims({ userId });
    if (refusals.length === 0) return;
    const sender = this.#sender;
    if (!sender) throw new Error("organization_inbox_claim is not registered in this process");
    const occurredAt = nowInstant().epochMilliseconds;
    for (const refusal of refusals) {
      await sender.send({ ...refusal, tenantId: refusal.userId, occurredAt });
    }
  }

  /**
   * Deactivates a refused account, unless already retired, then records user's fact, which user
   * keys on the stored stamp: a retry after a failed fact records it once. A gone account is left.
   */
  async deactivateRefused({ userId }: { userId: string }): Promise<void> {
    const account = await this.deps.users.findById({ id: userId });
    if (account === null) return;
    if (account.deactivatedAt === null) {
      await this.deps.users.deactivate({ id: userId, actor: INBOX_CLAIM_ACTOR });
    }
    await this.deps.users.recordDeactivated({ id: userId, actor: INBOX_CLAIM_ACTOR });
  }
}
