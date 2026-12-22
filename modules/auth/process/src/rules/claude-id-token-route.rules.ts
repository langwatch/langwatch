import { CLAUDE_PROVIDER_ID } from "@langwatch/enterprise-sso-contract/sign-in-providers";

const ID_TOKEN_ROUTES = ["/sign-in/social", "/link-social"] as const;

/**
 * Whether a request hands better-auth a Claude ID token directly. Claude has no client-side token
 * flow, and that route skips the callback's checks, so it is refused (ADR-268 decision 3).
 */
export function isClaudeIdTokenRequest({
  pathname,
  body,
}: {
  pathname: string;
  body: unknown;
}): boolean {
  if (!ID_TOKEN_ROUTES.some((route) => pathname.endsWith(route))) return false;
  if (typeof body !== "object" || body === null) return false;
  if (!("provider" in body) || body.provider !== CLAUDE_PROVIDER_ID) return false;
  return "idToken" in body && body.idToken !== undefined && body.idToken !== null;
}
