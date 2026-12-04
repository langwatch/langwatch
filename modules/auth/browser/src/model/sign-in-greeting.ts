import { explainErrorCode } from "./error-presentation.ts";

/** The refusals that sign the person out on purpose and carry why as the sign-in `reason`. */
const SIGN_IN_REASONS: ReadonlySet<string> = new Set(["identity_reauthentication_required"]);

/**
 * The log-in card's title and intro. A returning person whose session aged out
 * is told the one true thing, not greeted as a stranger nor told something failed.
 */
export function signInGreeting({
  recoveredEmail,
  reason,
}: {
  recoveredEmail: string | null;
  reason?: string | null;
}): {
  title: string;
  intro?: string;
} {
  const explained = reason && SIGN_IN_REASONS.has(reason) ? explainReason(reason) : null;
  if (explained) return { title: explained.title, intro: explained.description };
  if (!recoveredEmail) return { title: "Log in to LangWatch" };
  return {
    title: "Welcome back",
    intro: "Your session expired while you were away. Log in again to pick up where you left off.",
  };
}

function explainReason(code: string) {
  return explainErrorCode({ code, httpStatus: 403, meta: {}, tips: [], traceId: undefined });
}
