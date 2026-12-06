import { randomBytes } from "node:crypto";

import {
  type BlockedSignUp,
  type BlockedSignUpReason,
  DirectRegistrationUnavailableError,
  FrontDoorRateLimitedError,
  SignUpChallengeFailedError,
  SignUpChallengeUnavailableError,
  type SignUpVerificationRequest,
} from "@langwatch/auth-contract";
import {
  IdentityVerificationExpiredError,
  isOrganizationManagedDecision,
  normalizeIdentifierValue,
  type RoutingDecision,
} from "@langwatch/identity-contract";
import type { FirstTouch } from "@langwatch/onboarding-contract";
import { signUpRefusalFor, type SignUpVerdict } from "@langwatch/organization-contract";
import { nowInstant, type Instant } from "@langwatch/time";
import { EmailAlreadyRegisteredError, type UserApi } from "@langwatch/user-contract";

import type { SignUpChallengeChannel } from "../channels/sign-up-challenge.channel.ts";
import type { SignUpVerificationMailChannel } from "../channels/sign-up-verification-mail.channel.ts";
import type { SignUpVerificationTokenRepository } from "../repositories/signup-verification.repository.ts";
import { blockedSignUpReasonOf } from "../rules/blocked-sign-up.rules.ts";
import { budgetAddressOf } from "../rules/signup-verification-link.rules.ts";

/**
 * Sign-up's address confirmation (D13, ADR-117 §6): the link proves an address before an
 * account exists, and adopts an unfinished one that already does (rulings 2026-10-06, Auth 32).
 */

/** What an address already is to us: no account, an unconfirmed one, or a confirmed one. */
type SignUpAddressState = "unknown" | "awaiting_confirmation" | "confirmed";

export interface SignUpVerificationDeps {
  tokens: SignUpVerificationTokenRepository;
  mailer: SignUpVerificationMailChannel;
  users: Pick<UserApi, "findByEmail" | "adoptUnconfirmedAccount">;
  /** Ends every browser session of an account: an adoption ends those opened before the proof. */
  revokeAllBrowserSessions(input: Readonly<{ userId: string }>): Promise<void>;
  /** Where the address signs in; an organization's own connection refuses a password sign-up. */
  route(input: Readonly<{ identifier: string; breakGlass: boolean }>): Promise<RoutingDecision>;
  isWithinBudget(
    input: Readonly<{ key: string; windowSeconds: number; max: number }>,
  ): Promise<Readonly<{ allowed: boolean; retryAfterSeconds?: number | undefined }>>;
  /** Whether the installation admits a new account for this address. */
  checkSignUp(input: Readonly<{ email: string }>): Promise<SignUpVerdict>;
  /** Builds the link the email carries, from a minted token. */
  buildVerificationUrl(input: {
    token: string;
    callbackUrl?: string;
    firstTouch?: FirstTouch;
  }): string;
  /** The sign-in and password-reset pages an account-exists notice links to. */
  accountExistsLinks(): Readonly<{ signInUrl: string; resetPasswordUrl: string }>;
  /** No email configured at all; a named but unusable provider is a misconfiguration, not this. */
  isEmailUnconfigured(): Promise<boolean>;
  /** The human check every new-account link request passes first; null without Turnstile keys. */
  challenge: SignUpChallengeChannel | null;
  /** Posts a refusal as abuse to the signups channel; never awaited, never throws. */
  announceRefusal?: (input: BlockedSignUp) => void;
  now?: () => Instant;
  mintToken?: () => string;
}

/** What a screened link request mails: nothing, a new link, or a notice to an existing account. */
type ScreenedRequest =
  | Readonly<{ mail: "unsent" }>
  | Readonly<{ mail: "link" }>
  | Readonly<{ mail: "account_exists"; to: string }>;

/** Whether an existing account already holds the address's inbox (ADR-221). */
type MailboxHolding = Readonly<{ held: false }> | Readonly<{ held: true; holderEmail: string }>;

/** Namespaced: the same table holds other tokens, and none may be spent across features. */
const SIGN_UP_TOKEN_NAMESPACE = "identity-signup-verification:";

/** One hour, matching the reset link's lifetime and the email's promise. */
export const SIGN_UP_VERIFICATION_TTL_MS = 60 * 60 * 1000;

/** A link confirmed an address with no account behind it; `auth.register` spends this proof. */
const CONFIRMED_ADDRESS_NAMESPACE = "identity-signup-confirmed:";

/** Long enough to choose a password on the next screen; worthless in a closed tab. */
export const CONFIRMED_ADDRESS_TTL_MS = 30 * 60 * 1000;

/**
 * An address typed where no email could prove it (ADR-117, revision 2026-09-25). Its own
 * namespace keeps it from ever passing a confirmed-proof check.
 */
const UNCONFIRMED_ADDRESS_NAMESPACE = "identity-signup-unconfirmed:";

/** How long a spent link, opened again, still answers as it did the first time. */
export const SPENT_LINK_GRACE_MS = 24 * 60 * 60 * 1000;

/** The per-address budget: at most this many links an hour, whoever asks. */
const LINKS_PER_ADDRESS_PER_HOUR = 5;

/**
 * Sign-up links every caller together may ask for in an hour. Far above real sign-ups, it caps
 * what a run from many addresses can make us mail. Spec: specs/auth/rate-limiting.feature
 */
export const SIGN_UP_REQUESTS_PER_HOUR_FOR_ALL_CALLERS = 300;

const ALL_CALLERS_BUDGET_KEY = "auth.requestSignUpVerification:all-callers";

/** A token's address, and a credential only on links minted before both doors converged. */
interface PendingSignUp {
  email: string;
  passwordHash: string | null;
}

type CompletedVerification = {
  email: string;
  accountCreated: boolean;
  accountExists: boolean;
  addressProof: string | null;
  /** Spent by THIS request; a reopening inside the grace confirms but opens nothing. */
  freshClaim: boolean;
};

export class SignUpVerificationService {
  private readonly deps: SignUpVerificationDeps;

  private constructor(deps: SignUpVerificationDeps) {
    this.deps = deps;
  }

  static create(deps: SignUpVerificationDeps): SignUpVerificationService {
    return new SignUpVerificationService(deps);
  }

  /** What the address already is; a signed-out sign-up says it only where no mail can (ADR-117). */
  async addressState({ email }: { email: string }): Promise<SignUpAddressState> {
    const account = await this.deps.users.findByEmail({ email: normalizeIdentifierValue(email) });
    if (!account) return "unknown";

    return account.emailVerified ? "confirmed" : "awaiting_confirmation";
  }

  /** Whether the address holds an account, confirmed or not. */
  async addressIsRegistered({ email }: { email: string }): Promise<boolean> {
    return (await this.addressState({ email })) !== "unknown";
  }

  /** Sends a fresh confirmation link; asking twice sends twice and both links work. */
  async requestVerification({
    email,
    callbackUrl,
    firstTouch,
  }: {
    email: string;
    /** Rides on the link, so a fresh tab lands where the first one was headed. */
    callbackUrl?: string;
    /** Rides on the link too, so the tab it opens, on any device, keeps the sign-up's campaign. */
    firstTouch?: FirstTouch;
  }): Promise<void> {
    await this.issueLink({ email, passwordHash: null, callbackUrl, firstTouch });
  }

  /**
   * A signed-out sign-up's link. An organization's connection refuses; a confirmed address, or a
   * spelling of its inbox, gets a new one's answer and its account a sign-in notice. Without email
   * an existing account is named: there is no mail to say it in (ADR-117).
   */
  async requestNewAccountVerification({
    email,
    callbackUrl,
    firstTouch,
    captchaToken,
    callerCountry = null,
  }: {
    email: string;
    callbackUrl?: string;
    firstTouch?: FirstTouch;
    /** The Turnstile token every request carries where a challenge is set up. */
    captchaToken?: string;
    /** Cloudflare's country for the caller, named on the card a refusal as abuse posts. */
    callerCountry?: string | null;
  }): Promise<SignUpVerificationRequest> {
    const refused = (reason: BlockedSignUpReason) =>
      this.deps.announceRefusal?.({ email, reason, country: callerCountry });
    const screened = await this.screenNewAccountRequest({
      email,
      captchaToken,
    }).catch((error: unknown) => {
      const reason = blockedSignUpReasonOf(error);
      if (reason !== "not_abuse") refused(reason);
      throw error;
    });
    // Spent last, so only requests that passed every check above count towards it.
    const ceiling = await this.deps.isWithinBudget({
      key: ALL_CALLERS_BUDGET_KEY,
      windowSeconds: 60 * 60,
      max: SIGN_UP_REQUESTS_PER_HOUR_FOR_ALL_CALLERS,
    });
    if (!ceiling.allowed) {
      refused("all_callers_rate_limited");
      throw new FrontDoorRateLimitedError("Too many signup attempts. Please try again later.", {
        retryAfterSeconds: ceiling.retryAfterSeconds,
      });
    }

    if (screened.mail === "unsent") {
      return { sent: false, addressProof: await this.issueUnconfirmedAddressProof({ email }) };
    }
    if (screened.mail === "account_exists") {
      await this.deps.mailer.sendAccountExistsNotice({
        email: screened.to,
        ...this.deps.accountExistsLinks(),
      });
      return { sent: true };
    }
    await this.requestVerification({ email, callbackUrl, firstTouch });
    return { sent: true };
  }

  /** The checks a new-account request passes before anything is mailed; each refusal throws. */
  private async screenNewAccountRequest({
    email,
    captchaToken,
  }: {
    email: string;
    captchaToken: string | undefined;
  }): Promise<ScreenedRequest> {
    // The route answers per domain, as the public sign-in router already does, so it leaks nothing.
    const decision = await this.deps.route({ identifier: email, breakGlass: false });
    if (isOrganizationManagedDecision(decision)) {
      throw new DirectRegistrationUnavailableError();
    }
    // Before the address lookup, so without a solve every address gets the same answer (ADR-211).
    await this.assertChallengePassed({ token: captchaToken });
    const withoutEmail = await this.deps.isEmailUnconfigured();
    const state = await this.addressState({ email });
    if (withoutEmail && state !== "unknown") throw new EmailAlreadyRegisteredError();
    // An account awaiting confirmation is only finishing it. A confirmed one is asked like a new
    // address, so a refusal never tells the two apart.
    const mailbox: MailboxHolding =
      state === "awaiting_confirmation" ? { held: false } : await this.askSignUpPolicy({ email });
    if (withoutEmail && mailbox.held) throw new EmailAlreadyRegisteredError();

    const budget = await this.deps.isWithinBudget({
      key: `auth.requestSignUpVerification:address:${budgetAddressOf({ email })}`,
      windowSeconds: 60 * 60,
      max: LINKS_PER_ADDRESS_PER_HOUR,
    });
    if (!budget.allowed) {
      throw new FrontDoorRateLimitedError("Too many signup attempts. Please try again later.", {
        retryAfterSeconds: budget.retryAfterSeconds,
      });
    }
    if (withoutEmail) return { mail: "unsent" };
    if (mailbox.held) return { mail: "account_exists", to: mailbox.holderEmail };
    if (state === "confirmed") {
      return { mail: "account_exists", to: normalizeIdentifierValue(email) };
    }
    return { mail: "link" };
  }

  /**
   * Each refusal throws, except an inbox an account already holds: answered as that account is,
   * by mail to its own address. The holder's address goes in no error or log (ADR-221).
   */
  private async askSignUpPolicy({ email }: { email: string }): Promise<MailboxHolding> {
    const verdict = await this.deps.checkSignUp({ email });
    if (verdict.allowed) return { held: false };
    if (verdict.reason === "inbox_taken") return { held: true, holderEmail: verdict.holderEmail };
    throw signUpRefusalFor({ reason: verdict.reason });
  }

  /** Refuses a request whose Turnstile token did not pass; no keys, no check (ADR-211). */
  private async assertChallengePassed({ token }: { token: string | undefined }): Promise<void> {
    if (!this.deps.challenge) return;
    const verdict = await this.deps.challenge.verify({ token });
    if (verdict === "unavailable") throw new SignUpChallengeUnavailableError();
    if (verdict !== "passed") throw new SignUpChallengeFailedError({ reason: verdict });
  }

  /** Mints a single-use proof for an address that could not be mailed; it confirms nothing. */
  async issueUnconfirmedAddressProof({ email }: { email: string }): Promise<string> {
    const token = this.mintToken();
    await this.deps.tokens.issue({
      identifier: `${UNCONFIRMED_ADDRESS_NAMESPACE}${normalizeIdentifierValue(email)}`,
      token,
      expires: this.now().add({ milliseconds: CONFIRMED_ADDRESS_TTL_MS }),
    });
    return token;
  }

  /** Spends an unconfirmed proof; it counts only while the installation still has no email. */
  async claimUnconfirmedAddressProof({
    token,
    email,
  }: {
    token: string;
    email: string;
  }): Promise<boolean> {
    if (!(await this.deps.isEmailUnconfigured())) return false;
    return this.deps.tokens.claimExpected({
      token,
      identifier: `${UNCONFIRMED_ADDRESS_NAMESPACE}${normalizeIdentifierValue(email)}`,
      now: this.now(),
    });
  }

  /** Whether an unconfirmed proof is live and still counts, spending nothing. */
  async validateUnconfirmedAddressProof({
    token,
    email,
  }: {
    token: string;
    email: string;
  }): Promise<boolean> {
    if (!(await this.deps.isEmailUnconfigured())) return false;
    return this.deps.tokens.hasExpected({
      token,
      identifier: `${UNCONFIRMED_ADDRESS_NAMESPACE}${normalizeIdentifierValue(email)}`,
      now: this.now(),
    });
  }

  /**
   * Spends a link and answers the address it proved, with the proof `auth.register` spends.
   * An address holding an unfinished account adopts it instead; any other account refuses.
   */
  async completeVerification({ token }: { token: string }): Promise<CompletedVerification> {
    const now = this.now();
    const claimed = await this.deps.tokens.claim({
      token,
      now,
      keepSpentUntil: now.add({ milliseconds: SPENT_LINK_GRACE_MS }),
    });
    const pending = claimed.claimed ? parsePendingSignUp(claimed.identifier) : null;

    if (!pending) {
      const reopened = await this.reopenSpentLink({ token });
      if (reopened) return reopened;
      throw new IdentityVerificationExpiredError();
    }

    if (await this.addressIsRegistered({ email: pending.email })) {
      return this.adoptUnfinishedAccount({ email: pending.email });
    }

    // A credential on an old link is untrusted: the mailbox proves the address, not the hash.
    return {
      email: pending.email,
      accountCreated: false,
      accountExists: false,
      addressProof: await this.issueAddressProof({ email: pending.email }),
      freshClaim: true,
    };
  }

  /**
   * Spends a proof `completeVerification` minted. Single-use and bound to the
   * address: missing, expired, spent or another address's proof all answer false.
   */
  async claimAddressProof({ token, email }: { token: string; email: string }): Promise<boolean> {
    return this.deps.tokens.claimExpected({
      token,
      identifier: `${CONFIRMED_ADDRESS_NAMESPACE}${normalizeIdentifierValue(email)}`,
      now: this.now(),
    });
  }

  /** Whether the proof is live for this address, spending nothing: a ceremony checks
   *  before it starts. */
  async validateAddressProof({ token, email }: { token: string; email: string }): Promise<boolean> {
    return this.deps.tokens.hasExpected({
      token,
      identifier: `${CONFIRMED_ADDRESS_NAMESPACE}${normalizeIdentifierValue(email)}`,
      now: this.now(),
    });
  }

  /**
   * The proof adopts the account its address holds, unless an organization's connection now owns
   * that address. Every refusal reads as a dead link, and changes nothing about the account.
   */
  private async adoptUnfinishedAccount({
    email,
  }: {
    email: string;
  }): Promise<CompletedVerification> {
    const decision = await this.deps.route({ identifier: email, breakGlass: false });
    if (isOrganizationManagedDecision(decision)) throw new IdentityVerificationExpiredError();

    const adoption = await this.deps.users.adoptUnconfirmedAccount({ email });
    if (adoption !== "adopted") throw new IdentityVerificationExpiredError();

    // A session opened before the proof is as untrusted as the methods user just dropped.
    const adopted = await this.deps.users.findByEmail({ email });
    if (adopted) await this.deps.revokeAllBrowserSessions({ userId: adopted.id });

    // No proof: the account exists, so the door opens a session on it for this fresh claim.
    return {
      email,
      accountCreated: false,
      accountExists: true,
      addressProof: null,
      freshClaim: true,
    };
  }

  /** The same link opened again inside its grace: status only, no fresh proof. */
  private async reopenSpentLink({
    token,
  }: {
    token: string;
  }): Promise<CompletedVerification | null> {
    const spent = await this.deps.tokens.findSpent({ token, now: this.now() });
    const pending = spent ? parsePendingSignUp(spent.identifier) : null;
    if (!pending) return null;

    return {
      email: pending.email,
      accountCreated: false,
      accountExists: await this.addressIsRegistered({ email: pending.email }),
      addressProof: null,
      freshClaim: false,
    };
  }

  private async issueAddressProof({ email }: { email: string }): Promise<string> {
    const token = this.mintToken();

    await this.deps.tokens.issue({
      identifier: `${CONFIRMED_ADDRESS_NAMESPACE}${email}`,
      token,
      expires: this.now().add({ milliseconds: CONFIRMED_ADDRESS_TTL_MS }),
    });

    return token;
  }

  private async issueLink({
    email,
    passwordHash,
    callbackUrl,
    firstTouch,
  }: {
    email: string;
    passwordHash: string | null;
    callbackUrl?: string;
    firstTouch?: FirstTouch;
  }): Promise<void> {
    const normalized = normalizeIdentifierValue(email);
    const token = this.mintToken();

    await this.deps.tokens.issue({
      identifier: writePendingSignUp({ email: normalized, passwordHash }),
      token,
      expires: this.now().add({ milliseconds: SIGN_UP_VERIFICATION_TTL_MS }),
    });

    await this.deps.mailer.sendVerificationLink({
      email: normalized,
      verificationUrl: this.deps.buildVerificationUrl({ token, callbackUrl, firstTouch }),
    });
  }

  private now(): Instant {
    return this.deps.now?.() ?? nowInstant();
  }

  private mintToken(): string {
    return this.deps.mintToken?.() ?? defaultMintToken();
  }
}

function writePendingSignUp(pending: PendingSignUp): string {
  return `${SIGN_UP_TOKEN_NAMESPACE}${JSON.stringify(pending)}`;
}

/**
 * Reads a token row back, refusing anything that is not one of ours. A row
 * written by another feature, or by an older shape of this one, is not a
 * sign-up: answering null sends it down the same path as an expired link.
 */
function parsePendingSignUp(identifier: string): PendingSignUp | null {
  if (!identifier.startsWith(SIGN_UP_TOKEN_NAMESPACE)) {
    return null;
  }

  try {
    const parsed: unknown = JSON.parse(identifier.slice(SIGN_UP_TOKEN_NAMESPACE.length));
    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }

    if (!("email" in parsed) || typeof parsed.email !== "string" || parsed.email.length === 0) {
      return null;
    }
    const passwordHash = "passwordHash" in parsed ? parsed.passwordHash : null;

    return {
      email: parsed.email,
      passwordHash: typeof passwordHash === "string" ? passwordHash : null,
    };
  } catch {
    return null;
  }
}

function defaultMintToken(): string {
  return randomBytes(32).toString("base64url");
}
