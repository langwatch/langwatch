import { useState } from "react";

import { usePublicEnv } from "./use-public-env.ts";

/** What a sign-up address step renders its challenge with. */
export type SignUpChallengeWidgetProps = Readonly<{
  /** Null where the deployment set no Turnstile site key: nothing renders, nothing is sent. */
  siteKey: string | null;
  /** A new round starts a fresh widget: a token works once. */
  round: number;
  onToken: (token: string) => void;
  onExpire: () => void;
}>;

/**
 * Sign-up's Turnstile challenge (ADR-211): the token the widget last issued, the input a
 * request carries it in, and `renew`, called once a request was answered and the token spent.
 */
export function useSignUpChallenge(): {
  widget: SignUpChallengeWidgetProps;
  tokenInput: { captchaToken?: string };
  renew: () => void;
} {
  const siteKey = usePublicEnv().data.TURNSTILE_SITE_KEY ?? null;
  const [token, setToken] = useState<string | null>(null);
  const [round, setRound] = useState(0);

  return {
    widget: { siteKey, round, onToken: setToken, onExpire: () => setToken(null) },
    tokenInput: siteKey && token ? { captchaToken: token } : {},
    renew: () => {
      setToken(null);
      setRound((current) => current + 1);
    },
  };
}
