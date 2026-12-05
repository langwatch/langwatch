/**
 * The words #new-signups shows for a screening's signals (ADR-223): short, and never more about
 * the person than the post already shows. Spec: specs/auth/sign-up-screening.feature
 */
import type { SignUpSignalId } from "@langwatch/organization-contract";

const SIGN_UP_SIGNAL_WORDS: Readonly<Record<SignUpSignalId, string>> = {
  let_in: "On the let-in list",
  throwaway_domain: "Throwaway domain",
  banned_domain: "Banned domain",
  invited: "Invited",
  random_address: "Random-looking address",
  numbered_suffix: "Numbered suffix",
  established_github: "Established GitHub account",
  company_google_domain: "Company Google domain",
  company_name_series: "Company name in a series",
};

const NO_SIGNALS = "No warning signs";

/** One line of signal words, in the order the screening named them. */
export function reasonOf(signalIds: readonly SignUpSignalId[]): string {
  if (signalIds.length === 0) return NO_SIGNALS;
  return signalIds.map((id) => SIGN_UP_SIGNAL_WORDS[id]).join(" · ");
}

/** How many screenings named each signal, most first; a screening with none counts as no signs. */
export function tallyReasons(
  screenings: readonly Readonly<{ signalIds: readonly SignUpSignalId[] }>[],
): { reason: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const { signalIds } of screenings) {
    const words =
      signalIds.length === 0 ? [NO_SIGNALS] : signalIds.map((id) => SIGN_UP_SIGNAL_WORDS[id]);
    for (const word of new Set(words)) counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  return [...counts]
    .map(([reason, count]) => ({ reason, count }))
    .toSorted((a, b) => b.count - a.count);
}
