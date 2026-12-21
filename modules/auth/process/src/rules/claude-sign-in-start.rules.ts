import { CLAUDE_PROVIDER_ID } from "@langwatch/enterprise-sso-contract/sign-in-providers";
import { z } from "zod";

/** The social start and link routes name the provider; genericOAuth's name it providerId. */
const START_ROUTES = [
  { route: "/sign-in/social", field: "provider" },
  { route: "/link-social", field: "provider" },
  { route: "/sign-in/oauth2", field: "providerId" },
  { route: "/oauth2/link", field: "providerId" },
] as const;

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
  return START_ROUTES.some(
    ({ route, field }) => folded.endsWith(route) && parsed.data[field] === CLAUDE_PROVIDER_ID,
  );
}
