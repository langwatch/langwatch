import { Secret } from "@langwatch/secrets";

/** Cloudflare Turnstile's private key; the check is on only beside TURNSTILE_SITE_KEY (ADR-211). */
export const turnstileSecretKey = Secret.load("TURNSTILE_SECRET_KEY", { optional: true });

/** What a challenge token came to: it passed, none was sent, or the provider refused it. */
export type SignUpChallengeVerdict = "passed" | "missing" | "failed";

/** The human check a new address passes before it is sent a confirmation link (ADR-211). */
export abstract class SignUpChallengeChannel {
  /** Throws `auth_sign_up_challenge_unavailable` where the provider could not answer at all. */
  abstract verify(input: Readonly<{ token: string | undefined }>): Promise<SignUpChallengeVerdict>;
}
