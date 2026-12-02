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
