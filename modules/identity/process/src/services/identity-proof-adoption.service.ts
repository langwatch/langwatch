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
  type VerifyProvedAddressInput,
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

/** How long a credential identity wrote may wait for its queued identifier (ADR-220 v14). */
const QUEUED_IDENTIFIER_WINDOW_MS = 10 * 60_000;

/** The detach guard's refusal to leave a person with no verified way back. */
const STRANDS_USER = "identity_detach_strands_user";

/** The backfill's actor and command ids: this is its clean-up, so a later pass dedupes on them. */
const IDENTITY_BACKFILL_ACTOR = { type: "system" as const, id: "system:identity-backfill" };

interface IdentityProofAdoptionDeps {
  reads: Pick<IdentityBackfillRepository, "getUser" | "findAccountRows">;
  heads: Pick<IdentityHeadsRepository, "findHeads">;
  identity: Pick<IdentityAdoptionWrites, "verifyIdentifier" | "detachIdentifier">;
  secrets: Pick<IdentitySecretCarryService, "dropCredentials" | "findCredentialRows">;
  now: () => number;
}

/**
 * ADR-220 decision 6, identity's half: after a proof adopted an unconfirmed account, the
 * backfill's clean-up for that one person, run at once. Verifying the proved address confirms
 * the account, so it is a separate last step its callers take once everything else held (v14).
 */
export class IdentityProofAdoptionService {
  static create(deps: IdentityProofAdoptionDeps): IdentityProofAdoptionService {
    return new IdentityProofAdoptionService(deps);
  }

  private constructor(private readonly deps: IdentityProofAdoptionDeps) {}

  /**
   * Every live linked way in but `keep`, whatever the account rows say, as the adoption removed
   * them all. Incomplete while one stays live: a stranding detach, a detach the projection does
   * not show yet, or a removed account with no identifier yet. A confirmed account is left alone.
   */
  async retireWaysIn({
    userId,
    keep,
    removedAccountIds = [],
  }: RetireWaysInAfterAdoptionInput): Promise<AdoptionRetirement> {
    const [user] = await this.findUsers({ userId });
    if (!user || user.emailVerified) return { retired: 0, complete: true };

    const held = Object.values((await this.deps.heads.findHeads({ userId })).identifiers);
    const gone = held.filter(
      (head): head is IdentifierFact & { accountId: string } =>
        head.accountId !== null && !isKept({ head, keep }),
    );

    const stranded = new Set<string>();
    const detached: string[] = [];
    for (const head of gone.filter((candidate) => isLiveIdentifierState(candidate.state))) {
      if (await this.detach({ userId, head })) detached.push(head.identifierId);
      else stranded.add(accountLivenessKey(head.accountId));
    }
    // Level-triggered, as the backfill's: a retry drops what an interrupted run detached.
    await this.deps.secrets.dropCredentials({
      userId,
      accountIds: [...new Set(gone.map((head) => accountLivenessKey(head.accountId)))].filter(
        (accountId) => !stranded.has(accountId),
      ),
    });

    const after = Object.values((await this.deps.heads.findHeads({ userId })).identifiers);
    // A detach not shown yet, or a queued identifier that landed since the first read.
    const live = after.some(
      (head) =>
        head.accountId !== null && !isKept({ head, keep }) && isLiveIdentifierState(head.state),
    );
    const complete =
      stranded.size === 0 &&
      !live &&
      !(await this.isAwaiting({ userId, held, after, removedAccountIds }));
    return { retired: detached.length, complete };
  }

  /**
   * The backfill's establishment, on the proof's word, asked last: the account still holds the
   * address the proof proved. A refusal (another person holds it) is tolerated: it stays
   * unverified.
   */
  async verifyProvedAddress({ userId, provedAddress }: VerifyProvedAddressInput): Promise<void> {
    const [user] = await this.findUsers({ userId });
    const address = normalizeIdentifierValue(provedAddress);
    if (!user?.email || normalizeIdentifierValue(user.email) !== address) return;
    const held = Object.values((await this.deps.heads.findHeads({ userId })).identifiers);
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

  /**
   * A removed account that may still gain a live identifier: one the adoption names, or one whose
   * credential identity wrote within the queue's window (no row, no head), across retries. An
   * older headless credential can gain none (a carry for an account never headed): it is dropped.
   */
  private async isAwaiting({
    userId,
    held,
    after,
    removedAccountIds,
  }: {
    userId: string;
    held: IdentifierFact[];
    after: IdentifierFact[];
    removedAccountIds: readonly string[];
  }): Promise<boolean> {
    if (held.length === 0) return false;
    const keyed = (ids: (string | null)[]) =>
      new Set(ids.flatMap((id) => (id ? [accountLivenessKey(id)] : [])));
    const headed = keyed([...held, ...after].map((head) => head.accountId));
    const rows = keyed((await this.deps.reads.findAccountRows({ userId })).map((row) => row.id));
    const headless = (await this.deps.secrets.findCredentialRows({ userId })).filter(
      ({ accountId }) =>
        !rows.has(accountLivenessKey(accountId)) && !headed.has(accountLivenessKey(accountId)),
    );
    const since = this.deps.now() - QUEUED_IDENTIFIER_WINDOW_MS;
    const stale = keyed(
      headless.filter((row) => row.createdAtMs < since).map((row) => row.accountId),
    );
    await this.deps.secrets.dropCredentials({ userId, accountIds: [...stale] });
    return [...removedAccountIds, ...headless.map((row) => row.accountId)].some(
      (id) => !headed.has(accountLivenessKey(id)) && !stale.has(accountLivenessKey(id)),
    );
  }

  /** The person, or none once they are gone. */
  private findUsers({ userId }: { userId: string }): Promise<BackfillUserRow[]> {
    return this.deps.reads
      .getUser({ userId })
      .then((user) => [user])
      .catch((error: unknown) => {
        if (HandledError.isHandled(error) && error.code === "user_not_found") return [];
        throw error;
      });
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
}

/** The way in the proof vouches for: the reset's password, or the link the sign-in came through. */
function isKept({ head, keep }: { head: IdentifierFact; keep: AdoptionKeep }): boolean {
  if (keep.kind === "password") return head.provider === "credential";
  return head.providerId === keep.providerId && head.providerAccountId === keep.providerAccountId;
}
