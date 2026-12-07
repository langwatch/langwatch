import { HandledError } from "@langwatch/handled-error";
import {
  accountLivenessKey,
  type AdoptionKeep,
  type IdentifierFact,
  IdentityCommandRefusedError,
  isLiveIdentifierState,
  normalizeIdentifierValue,
} from "@langwatch/identity-contract";

import type {
  BackfillUserRow,
  IdentityBackfillRepository,
} from "../repositories/identity-backfill.repository.ts";
import type { IdentityHeadsRepository } from "../repositories/identity-heads.repository.ts";
import {
  detachOrphanCommandId,
  establishUserEmailCommandId,
} from "../rules/identity-command-id.rules.ts";
import type { IdentityAdoptionWrites } from "../rules/identity-writes.rules.ts";
import type { IdentitySecretCarryService } from "./identity-secret-carry.service.ts";

/** The backfill's actor and command ids: this is its clean-up, so a later pass dedupes on them. */
const IDENTITY_BACKFILL_ACTOR = { type: "system" as const, id: "system:identity-backfill" };

interface IdentityProofAdoptionDeps {
  reads: Pick<IdentityBackfillRepository, "getUser" | "findAccountRows">;
  heads: Pick<IdentityHeadsRepository, "findHeads">;
  identity: Pick<IdentityAdoptionWrites, "verifyIdentifier" | "detachIdentifier">;
  secrets: Pick<IdentitySecretCarryService, "dropCredentials">;
  now: () => number;
}

/**
 * ADR-220 decision 6, identity's half: after a proof adopted an account, the backfill's clean-up
 * for that one person, run at once and failing closed. The proved address is established first,
 * so retiring the pre-proof ways in never leaves the person without a way back.
 */
export class IdentityProofAdoptionService {
  static create(deps: IdentityProofAdoptionDeps): IdentityProofAdoptionService {
    return new IdentityProofAdoptionService(deps);
  }

  private constructor(private readonly deps: IdentityProofAdoptionDeps) {}

  /** Answers how many ways in it detached; a guard's refusal is thrown, never swallowed. */
  async retireWaysIn({
    userId,
    keep,
    removedAccountIds = [],
  }: {
    userId: string;
    keep: AdoptionKeep;
    removedAccountIds?: readonly string[];
  }): Promise<number> {
    const user = await this.deps.reads.getUser({ userId }).catch((error: unknown) => {
      if (HandledError.isHandled(error) && error.code === "user_not_found") return null;
      throw error;
    });
    if (!user) return 0;

    const liveAccountIds = new Set(
      (await this.deps.reads.findAccountRows({ userId })).map((account) => account.id),
    );
    const removed = new Set(removedAccountIds.map((id) => accountLivenessKey(id)));
    const held = Object.values((await this.deps.heads.findHeads({ userId })).identifiers);
    const gone = held.filter(
      (head): head is IdentifierFact & { accountId: string } =>
        head.accountId !== null &&
        (removed.has(accountLivenessKey(head.accountId)) ||
          !liveAccountIds.has(accountLivenessKey(head.accountId))) &&
        !isKept({ head, keep }),
    );
    const retiring = gone.filter((head) => isLiveIdentifierState(head.state));

    if (retiring.length > 0) await this.establishProvedAddress({ user, held });
    for (const head of retiring) {
      await this.deps.identity.detachIdentifier({
        tenantId: userId,
        userId,
        commandId: detachOrphanCommandId({
          identifierId: head.identifierId,
          accountId: head.accountId,
        }),
        identifierId: head.identifierId,
        occurredAtMs: this.deps.now(),
        actor: IDENTITY_BACKFILL_ACTOR,
      });
    }
    // Level-triggered, as the backfill's: a retry drops what an interrupted run detached.
    await this.deps.secrets.dropCredentials({
      userId,
      accountIds: [...new Set(gone.map((head) => accountLivenessKey(head.accountId)))],
    });
    return retiring.length;
  }

  /**
   * The backfill's establishment: `User.emailVerified`, which the adoption just set, verifies the
   * address. A refusal (another person holds it) is tolerated; the detach guard then decides.
   */
  private async establishProvedAddress({
    user,
    held,
  }: {
    user: BackfillUserRow;
    held: IdentifierFact[];
  }): Promise<void> {
    if (!user.emailVerified || !user.email) return;
    const address = normalizeIdentifierValue(user.email);
    const unproven = held.find(
      (head) =>
        head.provider === "email" &&
        head.accountId === null &&
        head.value === address &&
        head.state === "ATTACHED",
    );
    if (!unproven) return;
    try {
      await this.deps.identity.verifyIdentifier({
        tenantId: user.id,
        userId: user.id,
        commandId: establishUserEmailCommandId({ userId: user.id }),
        identifierId: unproven.identifierId,
        verificationId: null,
        method: "creation",
        occurredAtMs: this.deps.now(),
        actor: IDENTITY_BACKFILL_ACTOR,
      });
    } catch (error) {
      if (!(error instanceof IdentityCommandRefusedError)) throw error;
    }
  }
}

/** The way in the proof vouches for: the reset's password, or the link the sign-in came through. */
function isKept({ head, keep }: { head: IdentifierFact; keep: AdoptionKeep }): boolean {
  if (keep.kind === "password") return head.provider === "credential";
  return head.providerId === keep.providerId && head.providerAccountId === keep.providerAccountId;
}
