import { type Instant, nowInstant, toDate } from "@langwatch/time";
import type { GenericEndpointContext } from "better-auth";
import { APIError } from "better-auth/api";
import { z } from "zod";

/** What the guard asks before a credential ceremony may mint a session. */
export interface CredentialSignInPolicy {
  canSignIn(args: { userId: string; email: string }): Promise<boolean>;
}

const addressSchema = z.object({ email: z.string().min(1) });
const ceremonySchema = z.object({
  challengeId: z.string().min(1),
  userId: z.string().min(1),
  email: z.string().min(1),
  expiresAtMs: z.number().int(),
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

/**
 * Checks the verified password's user against the route its address takes,
 * retaining that proved address through a second factor
 * (specs/identity/sso-credential-enforcement.feature).
 */
export class CredentialSessionGuard {
  static create(policy: CredentialSignInPolicy): CredentialSessionGuard {
    return new CredentialSessionGuard(policy);
  }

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
    await this.authorize({ userId, email: ceremony.email });
  }

  /**
   * ADR-220 decision 6: an adoption landing between the check above and the insert removes the
   * way in and ends only the sessions it finds. So once inserted, a session minted from a
   * password or passkey that is gone is deleted and refused with the code a later try would get.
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
    // Enrolling a second factor rotates a session that was already authenticated.
    const rotatedFor = context.context.session?.user.id;
    if (TWO_FACTOR_PATHS.has(context.path) && rotatedFor === userId) return null;
    const accounts = await context.context.internalAdapter.findAccounts(userId);
    if (accounts.some((account) => account.providerId === "credential")) return null;
    return APIError.from("UNAUTHORIZED", {
      code: "INVALID_EMAIL_OR_PASSWORD",
      message: "Invalid email or password",
    });
  }

  /** Better Auth creates this challenge only after checking the password; its
   *  signed cookie names the companion, consumed before the final session, so
   *  a submitted address cannot replace the proved one. */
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
    const ceremony = ceremonySchema.parse({
      challengeId: verification.identifier,
      userId: verification.value,
      email,
      expiresAtMs: verification.expiresAt.epochMilliseconds,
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
