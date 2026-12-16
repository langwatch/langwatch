/** The two Turnstile keys a deployment set, which together turn the sign-up check on. */
export type TurnstileKeys = Readonly<{ siteKey: string; secretKey: string }>;

/** Both keys, or null: either one alone, or a blank one, leaves the check off (ADR-211). */
export function deriveTurnstileKeys({
  siteKey,
  secretKey,
}: {
  siteKey: string | undefined;
  secretKey: string | undefined;
}): TurnstileKeys | null {
  const site = siteKey?.trim();
  const secret = secretKey?.trim();
  return site && secret ? { siteKey: site, secretKey: secret } : null;
}

/** Which Turnstile keys a deployment set; one alone names the other for the boot warning. */
export type TurnstileKeyCoverage =
  | Readonly<{ coverage: "both" | "neither" }>
  | Readonly<{ coverage: "one"; missing: "TURNSTILE_SITE_KEY" | "TURNSTILE_SECRET_KEY" }>;

/** A blank key counts as unset, as it does for {@link deriveTurnstileKeys}. */
export function turnstileKeyCoverage({
  siteKey,
  secretKey,
}: {
  siteKey: string | undefined;
  secretKey: string | undefined;
}): TurnstileKeyCoverage {
  const hasSite = Boolean(siteKey?.trim());
  const hasSecret = Boolean(secretKey?.trim());
  if (hasSite && hasSecret) return { coverage: "both" };
  if (!hasSite && !hasSecret) return { coverage: "neither" };
  return { coverage: "one", missing: hasSite ? "TURNSTILE_SECRET_KEY" : "TURNSTILE_SITE_KEY" };
}
