/**
 * Better Auth's sign-ins that ask the human check first (ADR-211 v5, v6): the two hand-offs to a
 * provider (social, generic OAuth) and the password sign-in.
 */
const HUMAN_CHECKED_SIGN_IN_PATHS: ReadonlySet<string> = new Set([
  "/api/auth/sign-in/social",
  "/api/auth/sign-in/oauth2",
  "/api/auth/sign-in/email",
]);

/**
 * Whether a request is a sign-in that asks the human check. Repeated and trailing slashes are
 * folded first, so no spelling Better Auth might still route slips past. A CORS preflight
 * carries no token and starts nothing.
 */
export function isHumanCheckedSignIn({
  pathname,
  method,
}: {
  pathname: string;
  method: string;
}): boolean {
  if (method.toUpperCase() === "OPTIONS") return false;
  const folded = pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  return HUMAN_CHECKED_SIGN_IN_PATHS.has(folded);
}
