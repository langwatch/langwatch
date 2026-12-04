import type { Instant } from "@langwatch/time";

import type { StoredBrowserSession } from "../repositories/auth-session.repository.ts";
import { liveImpersonation } from "./impersonation-claims.rules.ts";

/**
 * How long after signing in a browser session may change the account's passkeys or mark an ops
 * approval passkey. specs: modules/auth/specs/recent-sign-in.feature
 */
export const RECENT_SIGN_IN_MS = 10 * 60 * 1000;

/** The Better Auth routes that add, rename or remove a passkey for a signed-in person. */
export const PASSKEY_CHANGE_PATHS: ReadonlySet<string> = new Set([
  "/passkey/generate-register-options",
  "/passkey/verify-registration",
  "/passkey/delete-passkey",
  "/passkey/update-passkey",
]);

/** Whether this endpoint path changes a signed-in person's passkeys. */
export function isPasskeyChangePath(path: string | undefined): boolean {
  return path !== undefined && PASSKEY_CHANGE_PATHS.has(path);
}

/**
 * Whether the session is this person's own, not acting as someone else, and began within
 * {@link RECENT_SIGN_IN_MS} of now. A session dated in the future is not recent.
 */
export function isRecentSignIn({
  session,
  userId,
  now,
}: {
  session: Pick<StoredBrowserSession, "userId" | "impersonation" | "createdAt">;
  userId: string;
  now: Instant;
}): boolean {
  if (session.userId !== userId) return false;
  const acting = liveImpersonation({
    sessionUserId: session.userId,
    claims: session.impersonation,
    now,
  });
  if (acting.kind !== "none") return false;
  const age = now.epochMilliseconds - session.createdAt.epochMilliseconds;
  return age >= 0 && age < RECENT_SIGN_IN_MS;
}
