import { TurnstileChallenge } from "@langwatch/design-system/turnstile-challenge";

/** Sign-up's human check (ADR-211); nothing at all where the deployment set no site key. */
export function SignUpChallengeWidget({
  siteKey,
  round,
  onToken,
  onExpire,
}: {
  siteKey: string | null;
  /** A new round remounts the widget, which starts a fresh challenge. */
  round: number;
  onToken: (token: string) => void;
  onExpire: () => void;
}) {
  if (!siteKey) return null;

  return <TurnstileChallenge key={round} siteKey={siteKey} onToken={onToken} onExpire={onExpire} />;
}
