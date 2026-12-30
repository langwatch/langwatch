import { ssoHandOffFailureMessage } from "../model/auth-failure-message.ts";

/** What a provider hand-off answers: `ok`, or the refusal's code and status. */
type HandOffResult = { ok?: boolean; code?: string; status?: number } | undefined;

/**
 * Watches a hand-off's answer. Each start clears the last refusal. A network failure throws
 * rather than answering, and is a refusal all the same.
 */
export function watchHandOff({
  handOff,
  setRefusal,
}: {
  handOff: Promise<HandOffResult> | void;
  setRefusal: (refusal: string | null) => void;
}): void {
  setRefusal(null);
  if (!handOff) return;
  const refuse = (message: string) => setRefusal(message);
  void handOff.then(
    (result) => {
      if (result && result.ok !== true) refuse(ssoHandOffFailureMessage(result));
    },
    () => refuse(ssoHandOffFailureMessage({})),
  );
}
