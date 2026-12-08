import { HandledError } from "@langwatch/handled-error";
import {
  accountLivenessKey,
  type AdoptionKeep,
  type AdoptionRetirement,
  type IdentifierFact,
  IdentityCommandRefusedError,
  isLiveIdentifierState,
  normalizeIdentifierValue,
  type RetireWaysInAfterAdoptionInput,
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

/** The detach guard's refusal to leave a person with no verified way back. */
const STRANDS_USER = "identity_detach_strands_user";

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
 * for that one person, run at once. The proved address is verified LAST, once every removed way
 * in is gone, since verifying it confirms the account (ADR-220 v13).
 */
export class IdentityProofAdoptionService {
  static create(deps: IdentityProofAdoptionDeps): IdentityProofAdoptionService {
    return new IdentityProofAdoptionService(deps);
  }

  private constructor(private readonly deps: IdentityProofAdoptionDeps) {}

  /** A way in only the not-yet-written link could replace stays, and the answer is unfinished. */
  async retireWaysIn({
    userId,
    keep,
    provedAddress,
    removedAccountIds = [],
  }: RetireWaysInAfterAdoptionInput): Promise<AdoptionRetirement> {
    const user = await this.deps.reads.getUser({ userId }).catch((error: unknown) => {
      if (HandledError.isHandled(error) && error.code === "user_not_found") return null;
      throw error;
    });
    if (!user) return { retired: 0, complete: true };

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

    const stranded = new Set<string>();
    let retired = 0;
    for (const head of gone.filter((candidate) => isLiveIdentifierState(candidate.state))) {
      if (await this.detach({ userId, head })) retired += 1;
      else stranded.add(accountLivenessKey(head.accountId));
    }
    // Level-triggered, as the backfill's: a retry drops what an interrupted run detached.
    await this.deps.secrets.dropCredentials({
      userId,
      accountIds: [...new Set(gone.map((head) => accountLivenessKey(head.accountId)))].filter(
        (accountId) => !stranded.has(accountId),
      ),
    });
    if (stranded.size > 0) return { retired, complete: false };

    await this.establishProvedAddress({ user, held, provedAddress });
    return { retired, complete: true };
  }

  /** False when the detach guard refuses to strand the person; any other refusal is thrown. */
  private async detach({
    userId,
    head,
  }: {
    userId: string;
    head: IdentifierFact & { accountId: string };
  }): Promise<boolean> {
    try {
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
      return true;
    } catch (error) {
      if (HandledError.isHandled(error) && error.code === STRANDS_USER) return false;
      throw error;
    }
  }

  /**
   * The backfill's establishment, on the proof's word: the account still holds the address the
   * proof proved. A refusal (another person holds it) is tolerated; the address stays unverified.
   */
  private async establishProvedAddress({
    user,
    held,
    provedAddress,
  }: {
    user: BackfillUserRow;
    held: IdentifierFact[];
    provedAddress: string;
  }): Promise<void> {
    const address = normalizeIdentifierValue(provedAddress);
    if (!user.email || normalizeIdentifierValue(user.email) !== address) return;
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
