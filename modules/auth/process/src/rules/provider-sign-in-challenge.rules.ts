/** Better Auth's two hand-offs to a provider: social (named providers) and generic OAuth. */
const PROVIDER_SIGN_IN_START_PATHS: ReadonlySet<string> = new Set([
  "/api/auth/sign-in/social",
  "/api/auth/sign-in/oauth2",
]);

/**
 * Whether a request would start a social or OAuth sign-in. Repeated and trailing slashes are
 * folded first, so no spelling Better Auth might still route slips past. A CORS preflight
 * carries no token and starts nothing.
 */
export function isProviderSignInStart({
  pathname,
  method,
}: {
  pathname: string;
  method: string;
}): boolean {
  if (method.toUpperCase() === "OPTIONS") return false;
  const folded = pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  return PROVIDER_SIGN_IN_START_PATHS.has(folded);
}
