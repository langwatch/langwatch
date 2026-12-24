import { Secret } from "@langwatch/secrets";

/** Cloudflare Turnstile's private key: the check is on only beside TURNSTILE_SITE_KEY (ADR-211). */
export const turnstileSecretKey = Secret.load("TURNSTILE_SECRET_KEY", { optional: true });

/** What a challenge token came to: passed, none sent, refused, or the provider never answered. */
export type SignUpChallengeVerdict = "passed" | "missing" | "failed" | "unavailable";

/** The Turnstile check before a sign-up link and a provider sign-in start (ADR-211). */
export abstract class SignUpChallengeChannel {
  /** `remoteIp` is the caller's resolved address, sent to siteverify when known. */
  abstract verify(
    input: Readonly<{ token: string | undefined; remoteIp?: string | undefined }>,
  ): Promise<SignUpChallengeVerdict>;
}
