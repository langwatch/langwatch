/**
 * The flood digest of held refusals (ADR-223, ADR-228): counts and words only, keyed by the holds
 * it covers so a retry finds its own post and a new hold of the same cards gets a new one.
 */
import { createHash } from "node:crypto";

import type { SignUpCardState } from "./sign-up-card-state.rules.ts";
import { tallyReasons } from "./sign-up-screening-reason.rules.ts";

type HeldCard = Readonly<{ cardKey: string; state: SignUpCardState | null }>;

/** One hold: the card and the event that held it. */
export function holdKeyOf({ cardKey, state }: HeldCard): string {
  return `${cardKey}@${state?.announcedBy ?? ""}`;
}

/** What one digest posts and marks for the held cards. */
export function digestOf({ held }: { held: readonly HeldCard[] }): {
  digestKey: string;
  refused: number;
  wouldBeRefused: number;
  reasons: { reason: string; count: number }[];
  /** The cards with a state, each marked by its own lane under its hold. */
  marks: { cardKey: string; holdKey: string }[];
} {
  const states = held.flatMap((card) => (card.state ? [card.state] : []));
  const wouldBeRefused = states.filter(
    (state) => state.verdict?.word === "would_be_refused",
  ).length;
  return {
    digestKey: createHash("sha256").update(held.map(holdKeyOf).toSorted().join(",")).digest("hex"),
    refused: states.length - wouldBeRefused,
    wouldBeRefused,
    reasons: tallyReasons(
      states.map((state) => ({
        signalIds: state.signals ?? [],
        otherwise: state.decidedBy.kind === "rule" ? state.decidedBy.words : "AI judge",
      })),
    ),
    marks: held.flatMap((card) =>
      card.state ? [{ cardKey: card.cardKey, holdKey: holdKeyOf(card) }] : [],
    ),
  };
}
