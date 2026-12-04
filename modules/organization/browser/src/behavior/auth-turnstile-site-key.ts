import { authWebConfigSchema } from "@langwatch/auth-contract";
import { readPublicAppConfig } from "@langwatch/browser/public-config";

/** Auth's Turnstile site key from the page's config: set only where auth runs the check. */
export function readAuthTurnstileSiteKey(): string | null {
  try {
    const slice = authWebConfigSchema.safeParse(readPublicAppConfig().auth);
    return slice.success ? (slice.data.turnstileSiteKey ?? null) : null;
  } catch {
    return null;
  }
}
