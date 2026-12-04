import { createHash } from "node:crypto";

import { type Instant, nowInstant, toDate } from "@langwatch/time";
import type { GenericEndpointContext } from "better-auth";
import { APIError } from "better-auth/api";
import { z } from "zod";

/** What the guard asks before a credential ceremony may mint a session. */
export interface CredentialSignInPolicy {
  canSignIn(args: { userId: string; email: string }): Promise<boolean>;
}

const addressSchema = z.object({ email: z.string().min(1) });
const passwordProofSchema = z.object({ password: z.string().min(1) });
const ceremonySchema = z.object({
  challengeId: z.string().min(1),
  userId: z.string().min(1),
  email: z.string().min(1),
  expiresAtMs: z.number().int(),
  /** The stored hash the sign-in's password verified against, so a replaced one is told apart. */
  passwordFingerprint: z.string().min(1),
});
const TWO_FACTOR_PATHS = new Set([
  "/two-factor/verify-totp",
  "/two-factor/verify-backup-code",
  "/two-factor/verify-otp",
]);
/** Paths whose proof already selected the user: a passkey, or an emailed reset or sign-up link. */
const USER_SELECTED_PATHS = new Set([
  "/passkey/verify-authentication",
  "/passkey/verify-registration",
  "/reset-password",
  "/sign-up/confirm-address",
]);
const ceremonyIdentifier = (challengeId: string): string => `sso-credential:${challengeId}`;
const PASSKEY_SIGN_IN_PATH = "/passkey/verify-authentication";
/** Paths whose session a password minted, alone or through its second factor. */
const PASSWORD_PATHS = new Set(["/sign-in/email", ...TWO_FACTOR_PATHS]);
const passkeyProofSchema = z.object({ response: z.object({ id: z.string().min(1) }) });
const fingerprint = (hash: string): string => createHash("sha256").update(hash).digest("base64url");
const passwordRefusal = (): APIError =>
  APIError.from("UNAUTHORIZED", {
    code: "INVALID_EMAIL_OR_PASSWORD",
    message: "Invalid email or password",
  });

/**
 * Checks the verified password's user against the route its address takes, retaining that
 * proved address through a second factor (specs/identity/sso-credential-enforcement.feature),
 * then, once the session is written, that its way in still holds (email-confirmation.feature).
 */
export class CredentialSessionGuard {
  static create(policy: CredentialSignInPolicy): CredentialSessionGuard {
    return new CredentialSessionGuard(policy);
  }

  /** The password a second factor's ceremony fingerprinted, until its session is rechecked. */
  private readonly ceremonyPasswords = new WeakMap<GenericEndpointContext, string>();

  private constructor(private readonly policy: CredentialSignInPolicy) {}

  async beforeSessionCreate({
    userId,
    context,
  }: {
    userId: string;
    context: GenericEndpointContext | null;
  }): Promise<void> {
    if (await this.authorizeSelectedUserSession({ userId, context })) return;
    if (context?.path === "/sign-in/email") {
      const { email } = addressSchema.parse(context.body);
      await this.authorize({ userId, email });
      return;
    }
    if (!context?.path || !TWO_FACTOR_PATHS.has(context.path)) return;
    // Enrolling a second factor can rotate an already authenticated session.
    if (context.context.session?.user.id === userId) return;

    const cookie = context.context.createAuthCookie("two_factor");
    const challengeId = await context.getSignedCookie(cookie.name, context.context.secret);
    if (!challengeId) throw this.refusal();

    const saved = await context.context.internalAdapter.consumeVerificationValue(
      ceremonyIdentifier(challengeId),
    );
    if (!saved) throw this.refusal();

    const ceremony = this.parseCeremony(saved.value);
    if (
      !ceremony ||
      ceremony.userId !== userId ||
      ceremony.challengeId !== challengeId ||
      ceremony.expiresAtMs <= nowInstant().epochMilliseconds
    ) {
      throw this.refusal();
    }
    this.ceremonyPasswords.set(context, ceremony.passwordFingerprint);
    await this.authorize({ userId, email: ceremony.email });
  }

  /**
   * ADR-220 decision 6: an adoption or a reset landing between the proof and the insert ends only
   * the sessions it finds. So once inserted, a session minted from a passkey that is gone or a
   * password the account no longer holds is deleted and refused with the code a later try gets.
   */
  async afterSessionCreate({
    session,
    context,
  }: {
    session: { userId: string; token: string };
    context: GenericEndpointContext | null;
  }): Promise<void> {
    if (!context?.path) return;
    const refusal = await this.goneWayIn({ userId: session.userId, context });
    if (!refusal) return;
    await context.context.internalAdapter.deleteSession(session.token);
    throw refusal;
  }

  /** The refusal owed when the way in this request proved is no longer held; null while it is. */
  private async goneWayIn({
    userId,
    context,
  }: {
    userId: string;
    context: GenericEndpointContext;
  }): Promise<APIError | null> {
    if (context.path === PASSKEY_SIGN_IN_PATH) {
      const proof = passkeyProofSchema.safeParse(context.body);
      const passkey = proof.success
        ? await context.context.adapter.findOne<{ userId: string }>({
            model: "passkey",
            where: [{ field: "credentialID", value: proof.data.response.id }],
          })
        : null;
      if (passkey?.userId === userId) return null;
      return APIError.from("UNAUTHORIZED", {
        code: "PASSKEY_NOT_FOUND",
        message: "Passkey not found",
      });
    }
    if (!context.path || !PASSWORD_PATHS.has(context.path)) return null;
    if (!TWO_FACTOR_PATHS.has(context.path)) {
      return (await this.provedPasswordHash({ userId, context })) ? null : passwordRefusal();
    }
    // Enrolling a second factor rotates a session that was already authenticated.
    if (context.context.session?.user.id === userId) return null;
    const proved = this.ceremonyPasswords.get(context);
    this.ceremonyPasswords.delete(context);
    const held = await this.heldPasswordHash({ userId, context });
    return proved && held && fingerprint(held) === proved ? null : passwordRefusal();
  }

  /** The stored hash the request's password verifies against now; null once it is replaced. */
  private async provedPasswordHash({
    userId,
    context,
  }: {
    userId: string;
    context: GenericEndpointContext;
  }): Promise<string | null> {
    const proof = passwordProofSchema.safeParse(context.body);
    const held = proof.success ? await this.heldPasswordHash({ userId, context }) : null;
    if (!proof.success || !held) return null;
    const verified = await context.context.password.verify({
      hash: held,
      password: proof.data.password,
    });
    return verified ? held : null;
  }

  private async heldPasswordHash({
    userId,
    context,
  }: {
    userId: string;
    context: GenericEndpointContext;
  }): Promise<string | null> {
    const accounts = await context.context.internalAdapter.findAccounts(userId);
    return accounts.find((account) => account.providerId === "credential")?.password ?? null;
  }

  /** Better Auth creates this challenge only after checking the password; its
   *  signed cookie names the companion, consumed before the final session, so a
   *  submitted address cannot replace the proved one. The password is checked
   *  again here, so the companion fingerprints the hash it holds now. */
  async beforeVerificationCreate({
    verification,
    context,
  }: {
    verification: { identifier: string; value: string; expiresAt: Instant };
    context: GenericEndpointContext | null;
  }): Promise<void> {
    if (
      context?.path !== "/sign-in/email" ||
      !verification.identifier.startsWith("2fa-") ||
      verification.identifier.startsWith("2fa-attempts-")
    ) {
      return;
    }

    const { email } = addressSchema.parse(context.body);
    const proved = await this.provedPasswordHash({ userId: verification.value, context });
    if (!proved) throw passwordRefusal();
    const ceremony = ceremonySchema.parse({
      challengeId: verification.identifier,
      userId: verification.value,
      email,
      expiresAtMs: verification.expiresAt.epochMilliseconds,
      passwordFingerprint: fingerprint(proved),
    });
    await context.context.internalAdapter.createVerificationValue({
      identifier: ceremonyIdentifier(ceremony.challengeId),
      value: JSON.stringify(ceremony),
      expiresAt: toDate(verification.expiresAt),
    });
  }

  private async authorizeSelectedUserSession({
    userId,
    context,
  }: {
    userId: string;
    context: GenericEndpointContext | null;
  }): Promise<boolean> {
    if (!context?.path || !USER_SELECTED_PATHS.has(context.path)) return false;
    const user = await context.context.internalAdapter.findUserById(userId);
    if (!user) throw this.refusal();
    await this.authorize({ userId, email: user.email });
    return true;
  }

  private parseCeremony(value: string): z.infer<typeof ceremonySchema> | null {
    let decoded: unknown;
    try {
      decoded = JSON.parse(value);
    } catch {
      return null;
    }
    const result = ceremonySchema.safeParse(decoded);
    return result.success ? result.data : null;
  }

  private async authorize(args: { userId: string; email: string }): Promise<void> {
    if (!(await this.policy.canSignIn(args))) throw this.refusal();
  }

  private refusal(): APIError {
    return APIError.from("BAD_REQUEST", {
      code: "EMAIL_PASSWORD_DISABLED",
      message:
        "Credential sign-in is disabled - use your identity provider or a current recovery grant.",
    });
  }
}
