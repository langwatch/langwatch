import type { AuthApi } from "@langwatch/auth-contract";
import { EmailSendingUnavailableError, FrontDoorRateLimitedError } from "@langwatch/auth-contract";
import { HandledError } from "@langwatch/handled-error";
import {
  type AccountIdentifier,
  type EmailIdentifierAdded,
  type IdentifierFact,
  type IdentityHeads,
  IdentityIdentifierAlreadyHeldError,
  IdentityIdentifierNotFoundError,
  IdentityIdentifierNotVerifiableError,
  type MethodsLastUsed,
  normalizeIdentifierValue,
} from "@langwatch/identity-contract";
import { Temporal } from "@langwatch/time";

import type { AddressConfirmationMailChannel } from "../channels/address-confirmation-mail.channel.ts";
import type { IdentityHeadsRepository } from "../repositories/identity-heads.repository.ts";
import type { IdentityRateLimitRepository } from "../repositories/identity-rate-limit.repository.ts";
import { newIdentityCommandId } from "../rules/identity-command-id.rules.ts";
import { assertDetachKeepsWayBack } from "../rules/identity-detach.rules.ts";
import type { IdentityUserGate } from "../rules/identity-user-gate.rules.ts";
import type { IdentityRequestedAdoptionService } from "./identity-requested-adoption.service.ts";
import type { IdentityService } from "./identity.service.ts";
import type { VerificationCeremonyService } from "./verification-ceremony.service.ts";

/** Main's throttle on the verbs that mail an unproved address, the own-address link included. */
const CONFIRMATION_MAILS_PER_HOUR = 10;
const HOUR_SECONDS = 60 * 60;

interface AccountIdentifiersServiceDeps {
  heads: IdentityHeadsRepository;
  identity: Pick<IdentityService, "attachIdentifier" | "markPrimary" | "detachIdentifier">;
  ceremony: Pick<VerificationCeremonyService, "mintEmailVerification">;
  mail: AddressConfirmationMailChannel;
  rateLimiter: IdentityRateLimitRepository;
  sessions: Pick<AuthApi, "listBrowserSessions">;
  /**
   * The account's own address and whether `User.emailVerified` holds it as
   * confirmed. Sign-in linking reads that column, so the row says confirmed
   * whenever it does, also when an operator set it by hand on an install with no mail.
   */
  accountAddress: (args: {
    userId: string;
  }) => Promise<{ email: string; confirmed: boolean } | null>;
  /** Whether this installation can send mail at all. */
  hasMailDelivery: () => Promise<boolean>;
  /** The per-user write gate: an unadopted user's address is never attached here. */
  isLatched: IdentityUserGate;
  /** Takes one signed-in person on, so a link only identity completes can work (ADR-220 v3). */
  adoption: Pick<IdentityRequestedAdoptionService, "adopt">;
  now?: () => number;
}

/**
 * The account's own sign-in addresses: listing, adding, confirming and giving one up, built from
 * identity's own pieces — the attach and detach commands, D01's PKCE ceremony, and the detach
 * guard's own predicate for hiding Remove. Spec: specs/identity/authentication-settings.feature
 */
export class AccountIdentifiersService {
  private readonly deps: AccountIdentifiersServiceDeps;
  private readonly now: () => number;

  static create(deps: AccountIdentifiersServiceDeps): AccountIdentifiersService {
    return new AccountIdentifiersService(deps);
  }

  private constructor(deps: AccountIdentifiersServiceDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  /** The guard read out loud before the click; `removeIdentifier` still asks it. */
  async listIdentifiers({ userId }: { userId: string }): Promise<AccountIdentifier[]> {
    const [heads, accountAddress] = await Promise.all([
      this.deps.heads.findHeads({ userId }),
      this.deps.accountAddress({ userId }),
    ]);
    const confirmedAccountAddress = accountAddress?.confirmed
      ? normalizeIdentifierValue(accountAddress.email)
      : null;

    return Object.values(heads.identifiers)
      .filter((head) => head.state !== "DETACHED")
      .toSorted((left, right) => left.attachedAtMs - right.attachedAtMs)
      .map((head) => {
        const isActive = head.state === "VERIFIED" || head.state === "PRIMARY";
        // An identifier nobody could have signed in with strands nobody.
        const verdict: DetachVerdict = isActive
          ? detachVerdict({ heads, identifierId: head.identifierId })
          : { removable: true };
        const confirmed =
          isActive ||
          (head.provider === "email" &&
            head.value !== null &&
            confirmedAccountAddress !== null &&
            normalizeIdentifierValue(head.value) === confirmedAccountAddress);
        return {
          identifierId: head.identifierId,
          accountId: head.accountId,
          provider: head.provider,
          value: head.value,
          isPrimary: head.state === "PRIMARY",
          confirmed,
          // Only an email can be confirmed by an emailed link, and only one
          // that has not been.
          resendable: head.provider === "email" && !confirmed,
          removable: verdict.removable,
          refusalCode: verdict.removable ? null : verdict.refusalCode,
          demotesFirst: head.state === "PRIMARY",
        };
      });
  }

  /**
   * Attaches the address unverified and mails its confirmation. Only an address already on THIS
   * account is refused: somebody else's is refused at verification, where it is no oracle.
   */
  async addEmailIdentifier({
    userId,
    email,
    codeChallenge,
  }: {
    userId: string;
    email: string;
    codeChallenge: string;
  }): Promise<EmailIdentifierAdded> {
    // Adding an address IS sending it a link: without a way to send one the
    // address could only ever sit there unconfirmed.
    await this.requireMailDelivery();
    await this.meter({ key: `identity.addEmailIdentifier:${userId}` });

    const normalizedValue = normalizeIdentifierValue(email);
    const holders = await this.activeHolders({ normalizedValue });
    if (holders.some((holder) => holder.userId === userId)) {
      throw new IdentityIdentifierAlreadyHeldError(
        `add_email_identifier: ${normalizedValue} is already live on this account`,
      );
    }

    const identifierId = await this.attachUnverified({
      userId,
      email,
      flow: "settings-add-address",
    });
    await this.sendConfirmationFor({ userId, identifierId, codeChallenge });
    return { identifierId };
  }

  private async attachUnverified({
    userId,
    email,
    flow,
  }: {
    userId: string;
    email: string;
    flow: string;
  }): Promise<string> {
    const normalizedValue = normalizeIdentifierValue(email);
    await this.deps.identity.attachIdentifier({
      tenantId: userId,
      userId,
      commandId: newIdentityCommandId(),
      accountId: null,
      provider: "email",
      providerId: null,
      issuer: null,
      providerAccountId: null,
      value: email,
      occurredAtMs: this.now(),
      ceremony: { flow },
      actor: { type: "user", id: userId },
    });

    // Read back from the heads, never the returned facts (ADR-135): the link must name a row
    // that exists, and the attach waits for the fold before it returns.
    const heads = await this.deps.heads.findHeads({ userId });
    const attached = Object.values(heads.identifiers).find(
      (head) =>
        head.provider === "email" &&
        head.value === normalizedValue &&
        head.state !== "DETACHED" &&
        head.state !== "DEAD_END",
    );
    if (!attached) {
      throw new IdentityIdentifierAlreadyHeldError(
        `add_email_identifier: nothing live carries ${normalizedValue} after the attach`,
      );
    }
    return attached.identifierId;
  }

  /** A fresh ceremony every time, so the newest link is the only one that works. */
  async resendConfirmation({
    userId,
    identifierId,
    codeChallenge,
  }: {
    userId: string;
    identifierId: string;
    codeChallenge: string;
  }): Promise<void> {
    await this.requireMailDelivery();
    await this.meter({ key: `identity.resendIdentifierConfirmation:${userId}` });
    await this.sendConfirmationFor({ userId, identifierId, codeChallenge });
  }

  /**
   * The session's own address, resolved here rather than taken from the caller, through the
   * same PKCE ceremony as an added address: the mailed link alone confirms nothing.
   */
  async sendOwnAddressConfirmation({
    userId,
    email,
    codeChallenge,
  }: {
    userId: string;
    email: string;
    codeChallenge: string;
  }): Promise<EmailIdentifierAdded> {
    await this.meter({ key: `identity.sendOwnAddressConfirmation:${userId}` });
    const normalizedValue = normalizeIdentifierValue(email);
    await this.requireTakenOn({ userId, normalizedValue });
    const heads = await this.deps.heads.findHeads({ userId });
    const own = Object.values(heads.identifiers).filter(
      (head) => head.provider === "email" && head.value === normalizedValue,
    );
    const attached = own.find((head) => head.state === "ATTACHED");
    if (!attached && own.some((head) => head.state !== "DETACHED")) {
      throw new IdentityIdentifierNotVerifiableError(
        `send_own_address_confirmation: ${normalizedValue} is not awaiting confirmation`,
      );
    }
    const identifierId =
      attached?.identifierId ?? (await this.attachMissingOwnAddress({ userId, email }));

    await this.sendConfirmationFor({ userId, identifierId, codeChallenge });
    return { identifierId };
  }

  /**
   * Only identity completes the link, and it writes nothing live for a person it has not taken
   * on (ADR-101): one asking about their own unconfirmed address is taken on first; the
   * backfill's own hold and an operator's pin still keep them out, and nothing is mailed.
   */
  private async requireTakenOn({
    userId,
    normalizedValue,
  }: {
    userId: string;
    normalizedValue: string;
  }): Promise<void> {
    if (await this.deps.isLatched({ userId })) return;
    const account = await this.deps.accountAddress({ userId });
    if (
      account !== null &&
      !account.confirmed &&
      normalizeIdentifierValue(account.email) === normalizedValue
    ) {
      await this.deps.adoption.adopt({ userId });
    }
    if (!(await this.deps.isLatched({ userId }))) {
      throw new IdentityIdentifierNotFoundError(
        `send_own_address_confirmation: no email identifier carries ${normalizedValue}`,
      );
    }
  }

  /**
   * An account born unconfirmed by a way in that records no address carries none to confirm:
   * attach the account's own address unverified, once identity has taken the person on.
   */
  private async attachMissingOwnAddress({
    userId,
    email,
  }: {
    userId: string;
    email: string;
  }): Promise<string> {
    const normalizedValue = normalizeIdentifierValue(email);
    const account = await this.deps.accountAddress({ userId });
    const isOwn = account !== null && normalizeIdentifierValue(account.email) === normalizedValue;
    if (!isOwn) {
      throw new IdentityIdentifierNotFoundError(
        `send_own_address_confirmation: no email identifier carries ${normalizedValue}`,
      );
    }
    if (account.confirmed) {
      throw new IdentityIdentifierNotVerifiableError(
        `send_own_address_confirmation: ${normalizedValue} is not awaiting confirmation`,
      );
    }
    return this.attachUnverified({ userId, email, flow: "own-address-confirmation" });
  }

  private async requireMailDelivery(): Promise<void> {
    if (!(await this.deps.hasMailDelivery())) throw new EmailSendingUnavailableError();
  }

  /** A primary demotes before it detaches (D01); with no successor the detach guard refuses. */
  async removeIdentifier({
    userId,
    identifierId,
  }: {
    userId: string;
    identifierId: string;
  }): Promise<void> {
    const heads = await this.deps.heads.findHeads({ userId });
    const head = heads.identifiers[identifierId];
    if (!head || head.state === "DETACHED") {
      throw new IdentityIdentifierNotFoundError(
        `remove_identifier: ${identifierId} is not a live identifier of this user`,
      );
    }

    const [successor] = head.state === "PRIMARY" ? successorsTo({ heads, identifierId }) : [];
    if (successor) {
      await this.deps.identity.markPrimary({
        tenantId: userId,
        userId,
        commandId: newIdentityCommandId(),
        identifierId: successor.identifierId,
        occurredAtMs: this.now(),
        actor: { type: "user", id: userId },
      });
    }

    await this.deps.identity.detachIdentifier({
      tenantId: userId,
      userId,
      commandId: newIdentityCommandId(),
      identifierId,
      occurredAtMs: this.now(),
      actor: { type: "user", id: userId },
    });
  }

  /** Newest session first: the first naming a method is its last use. Sessions age out, so an
   *  absent method means "not in any session we still hold", never "never used". */
  async getMethodsLastUsed({ userId }: { userId: string }): Promise<MethodsLastUsed> {
    const sessions = (await this.deps.sessions.listBrowserSessions({ userId })).toSorted(
      (left, right) => instantMs(right.signedInAt) - instantMs(left.signedInAt),
    );

    const byIdentifier: Record<string, string> = {};
    for (const session of sessions) {
      if (session.identifierId && !(session.identifierId in byIdentifier)) {
        byIdentifier[session.identifierId] = session.signedInAt;
      }
    }
    const secondFactor = sessions.find((session) => session.secondFactorProven);

    return { byIdentifier, secondFactorAt: secondFactor?.signedInAt ?? null };
  }

  private async meter({ key }: { key: string }): Promise<void> {
    const decision = await this.deps.rateLimiter.check(key, {
      requests: CONFIRMATION_MAILS_PER_HOUR,
      seconds: HOUR_SECONDS,
    });
    if (!decision.allowed) {
      throw new FrontDoorRateLimitedError("Too many attempts. Please try again later.", {
        retryAfterSeconds: decision.retryAfterSeconds,
      });
    }
  }

  private async activeHolders({
    normalizedValue,
  }: {
    normalizedValue: string;
  }): Promise<{ userId: string }[]> {
    try {
      return [await this.deps.heads.getActiveIdentifierByValue({ normalizedValue })];
    } catch (error) {
      if (HandledError.isHandled(error) && error.code === "identity_identifier_not_found") {
        return [];
      }
      throw error;
    }
  }

  private async sendConfirmationFor({
    userId,
    identifierId,
    codeChallenge,
  }: {
    userId: string;
    identifierId: string;
    codeChallenge: string;
  }): Promise<void> {
    const head = await this.deps.heads.getIdentifier({ userId, identifierId });
    if (!head.value) {
      throw new IdentityIdentifierNotFoundError(
        `send_confirmation: ${identifierId} is not an addressable identifier of this user`,
      );
    }
    // The ceremony refuses anything but this user's ATTACHED email identifier.
    const minted = await this.deps.ceremony.mintEmailVerification({
      userId,
      identifierId,
      codeChallenge,
    });
    await this.deps.mail.sendConfirmation({
      email: head.value,
      identifierId,
      verificationId: minted.verificationId,
      token: minted.token,
    });
  }
}

type DetachVerdict = { removable: true } | { removable: false; refusalCode: string };

/** The detach guard's own verdict on giving this identifier up, with its refusal code. */
function detachVerdict({
  heads,
  identifierId,
}: {
  heads: IdentityHeads;
  identifierId: string;
}): DetachVerdict {
  try {
    assertDetachKeepsWayBack({ heads, identifierId });
    return { removable: true };
  } catch (error) {
    if (HandledError.isHandled(error) && error.code === "identity_detach_strands_user") {
      return { removable: false, refusalCode: error.code };
    }
    throw error;
  }
}

/** Who takes PRIMARY over, best first: an addressed identifier, most recently confirmed. */
function successorsTo({
  heads,
  identifierId,
}: {
  heads: IdentityHeads;
  identifierId: string;
}): IdentifierFact[] {
  const candidates = Object.values(heads.identifiers).filter(
    (head) => head.identifierId !== identifierId && head.state === "VERIFIED",
  );
  const addressed = candidates.filter((head) => head.provider !== "passkey");
  const pool = addressed.length > 0 ? addressed : candidates;
  return pool.toSorted(
    (left, right) =>
      (right.verifiedAtMs ?? right.attachedAtMs) - (left.verifiedAtMs ?? left.attachedAtMs),
  );
}

function instantMs(iso: string): number {
  return Temporal.Instant.from(iso).epochMilliseconds;
}
