import { GATED_SSO_INITIATION_SUFFIXES } from "@langwatch/auth-contract";
import { CLAUDE_PROVIDER_ID } from "@langwatch/enterprise-sso-contract/sign-in-providers";
import { z } from "zod";

/** Every start route ADR-027 gates; a new one fails to compile until it names its field. */
const PROVIDER_FIELD: Record<
  (typeof GATED_SSO_INITIATION_SUFFIXES)[number],
  "provider" | "providerId"
> = {
  "/sign-in/social": "provider",
  "/link-social": "provider",
  "/sign-in/oauth2": "providerId",
  "/oauth2/link": "providerId",
};

const startBody = z.object({ provider: z.unknown(), providerId: z.unknown() }).partial();

/** Whether a request starts a Claude sign-in or a Claude link, on any route that can. */
export function isClaudeSignInStart({
  pathname,
  body,
}: {
  pathname: string;
  body: unknown;
}): boolean {
  const parsed = startBody.safeParse(body);
  if (!parsed.success) return false;
  const folded = pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  return GATED_SSO_INITIATION_SUFFIXES.some(
    (route) => folded.endsWith(route) && parsed.data[PROVIDER_FIELD[route]] === CLAUDE_PROVIDER_ID,
  );
}
