import { CLAUDE_PROVIDER_ID } from "@langwatch/enterprise-sso-contract/sign-in-providers";

/**
 * Whether this is Claude's callback arriving without `iss`. Anthropic sends it on every redirect,
 * success or refusal, and requires it checked; better-auth compares it only when present
 * (ADR-268 decision 4).
 */
export function isClaudeCallbackWithoutIssuer({
  pathname,
  query,
  body,
}: {
  pathname: string;
  query: unknown;
  body: unknown;
}): boolean {
  if (!pathname.endsWith(`/callback/${CLAUDE_PROVIDER_ID}`)) return false;
  const issuer = issuerOf(query) ?? issuerOf(body);
  return typeof issuer !== "string" || issuer === "";
}

function issuerOf(source: unknown): unknown {
  return typeof source === "object" && source !== null && "iss" in source ? source.iss : undefined;
}
