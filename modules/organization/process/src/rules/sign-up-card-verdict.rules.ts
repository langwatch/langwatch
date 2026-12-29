/**
 * A sign-up card's verdict (ADR-228): what each event moves it to, who owns that move, and the
 * verdict refolded from the moves alone, so any order or an erasure leaves the same card.
 */
import type { Move, SignUpCardEvent, SignUpCardState } from "./sign-up-card-state.rules.ts";
import { type CardVerdict, REFUSAL_WORDS } from "./sign-up-card-words.rules.ts";
import { heldWithoutAnswerReasonOf, reasonOf } from "./sign-up-screening-reason.rules.ts";
import { isHeldForMissingAnswer } from "./sign-up-screening.rules.ts";

/** Same moment: a review beats a company check, which beats a screening, which beats a refusal. */
export const RANK = { refused: 0, screened: 1, company: 2, review: 3 } as const;

export type Verdict = Readonly<{ word: CardVerdict; rank: number }>;
/** An event that names no verdict leaves the card's as it was. */
const UNCHANGED = { word: "unchanged" } as const;
type VerdictMove = Verdict | typeof UNCHANGED;

function screenedMove(event: SignUpCardEvent): VerdictMove {
  if (event.decision === "allow") return { word: "allowed", rank: RANK.screened };
  // Watch holds nobody, under review or not: unsure lets them in, a refusal only would be.
  if (event.decision === "unsure") {
    return { word: event.mode === "watch" ? "allowed" : "held", rank: RANK.screened };
  }
  if (event.decision !== "refuse") return UNCHANGED;
  if (event.mode === "watch") return { word: "would_be_refused", rank: RANK.screened };
  if (event.underReview) return { word: "held_red", rank: RANK.screened };
  return { word: "refused", rank: RANK.screened };
}

export const isStaff = (rank: number): boolean => rank === RANK.review;

export function verdictMoveOf(event: SignUpCardEvent): VerdictMove {
  switch (event.kind) {
    case "refused":
      return { word: "refused", rank: RANK.refused };
    case "screened":
      return screenedMove(event);
    case "company":
      if (!event.underReview) return UNCHANGED;
      // Watch holds nobody: a company refusal there only would be refused, unsure changes nothing.
      if (event.mode === "watch") {
        return event.decision === "refuse"
          ? { word: "would_be_refused", rank: RANK.company }
          : UNCHANGED;
      }
      return { word: event.decision === "refuse" ? "held_red" : "held", rank: RANK.company };
    case "accepted":
      return { word: "accepted", rank: RANK.review };
    case "switched_off":
      return { word: "switched_off", rank: RANK.review };
    default:
      return UNCHANGED;
  }
}

export function decidedByOf(event: SignUpCardEvent): SignUpCardState["decidedBy"] {
  if (event.kind === "refused" && event.refusal) {
    return { kind: "rule", words: REFUSAL_WORDS[event.refusal] };
  }
  if (event.decidedBy === "model" && event.modelRefuseProbability !== undefined) {
    return { kind: "model", refuseProbability: event.modelRefuseProbability };
  }
  if (event.decidedBy === "series") return { kind: "series" };
  const signalIds = event.signalIds ?? [];
  return {
    kind: "rule",
    words: heldWithoutAnswer(event) ? heldWithoutAnswerReasonOf(signalIds) : reasonOf(signalIds),
  };
}

/**
 * Held in enforce because the model was asked and gave no answer; no key is no question. An
 * account its own signals hold keeps their words, answer or not.
 */
function heldWithoutAnswer(event: SignUpCardEvent): boolean {
  const { modelReason } = event.details;
  return (
    isHeldForMissingAnswer({
      decision: event.decision,
      decidedBy: event.decidedBy,
      signalIds: event.signalIds ?? [],
    }) &&
    event.underReview === true &&
    event.mode === "enforce" &&
    modelReason !== undefined &&
    modelReason !== "model_unavailable"
  );
}

/** A staff decision outranks any screening whatever its time; otherwise the later one wins. */
type Moment = { at: number; rank: number; key?: string };

/** Staff first, then time, then rank; a tie goes to the larger event key, not arrival order. */
export const later = ({ candidate, current }: { candidate: Moment; current: Moment }): boolean => {
  if (isStaff(candidate.rank) !== isStaff(current.rank)) return isStaff(candidate.rank);
  if (candidate.at !== current.at) return candidate.at > current.at;
  if (candidate.rank !== current.rank) return candidate.rank > current.rank;
  return (candidate.key ?? "") >= (current.key ?? "");
};

/** The account and screening an event belongs to: its own, else its screening's link. */
export function ownerOf({
  before,
  event,
}: {
  before: SignUpCardState;
  event: SignUpCardEvent;
}): Owned {
  const { userId, screeningId } = event.details;
  const owner = userId ?? (screeningId ? before.links?.[screeningId] : undefined);
  return { ...(owner ? { userId: owner } : {}), ...(screeningId ? { screeningId } : {}) };
}

export type Owned = { userId?: string; screeningId?: string };

/** A link names its screening's account: that screening's moves and verdict take it, no other. */
export function boundBy({
  before,
  event,
}: {
  before: SignUpCardState;
  event: SignUpCardEvent;
}): Pick<SignUpCardState, "moves" | "verdict" | "links"> {
  const { userId, screeningId } = event.details;
  if (event.kind !== "linked" || !userId || !screeningId) return before;
  const bind = <T extends Owned>(one: T): T =>
    one.screeningId === screeningId && one.userId === undefined ? { ...one, userId } : one;
  return {
    links: { ...before.links, [screeningId]: userId },
    moves: before.moves?.map(bind),
    verdict: before.verdict && bind(before.verdict),
  };
}

/** The verdict and decision an event moved the card to, kept for a refold. */
export function moveOf({
  event,
  verdict,
  owner,
}: {
  event: SignUpCardEvent;
  verdict: Verdict;
  owner: Owned;
}): Move {
  return {
    key: event.eventKey,
    word: verdict.word,
    at: event.occurredAt,
    rank: verdict.rank,
    ...owner,
    ...(isStaff(verdict.rank)
      ? {}
      : { decidedBy: decidedByOf(event), signals: [...(event.signalIds ?? [])] }),
  };
}

/** The verdict and who decided, refolded from these moves alone: the fold's own choice. */
export function decisionOf({
  moves,
}: {
  moves: readonly Move[];
}): Pick<SignUpCardState, "verdict" | "decidedBy" | "decidedAt" | "signals"> {
  const best = (from: readonly Move[]) =>
    from.reduce<Move[]>((kept, move) => {
      const [top] = kept;
      return top && !later({ candidate: move, current: top }) ? kept : [move];
    }, []);
  const [verdict] = best(moves);
  const [decider] = best(moves.filter((move) => !isStaff(move.rank)));
  return {
    verdict: verdict
      ? {
          word: verdict.word,
          at: verdict.at,
          rank: verdict.rank,
          key: verdict.key,
          ...(verdict.userId ? { userId: verdict.userId } : {}),
          ...(verdict.screeningId ? { screeningId: verdict.screeningId } : {}),
        }
      : null,
    decidedBy: decider?.decidedBy ?? { kind: "none" },
    decidedAt: decider ? { at: decider.at, rank: decider.rank, key: decider.key } : null,
    signals: decider?.signals ?? [],
  };
}

type Decision = Pick<
  SignUpCardState,
  "verdict" | "decidedBy" | "decidedAt" | "signals" | "moves" | "links"
>;

/**
 * The verdict, who decided and the moves after one event's `verdict` (null: it names none). Who
 * decided follows the latest screening or refusal by its own time; staff never replace it.
 */
export function decisionAfter({
  before,
  event,
  verdict,
}: {
  before: SignUpCardState;
  event: SignUpCardEvent;
  verdict: Verdict | null;
}): Decision {
  const owner = ownerOf({ before, event });
  const bound = boundBy({ before, event });
  const at = event.occurredAt;
  const links = bound.links ? { links: bound.links } : {};
  if (verdict === null) {
    return { ...pickDecided(before), verdict: bound.verdict, moves: bound.moves, ...links };
  }
  const candidate = { at, rank: verdict.rank, key: event.eventKey };
  const takes = before.verdict === null || later({ candidate, current: before.verdict });
  const decides =
    !isStaff(verdict.rank) &&
    (before.decidedAt === null || later({ candidate, current: before.decidedAt }));
  return {
    verdict: takes ? { word: verdict.word, ...candidate, ...owner } : bound.verdict,
    decidedBy: decides ? decidedByOf(event) : before.decidedBy,
    decidedAt: decides ? candidate : before.decidedAt,
    signals: decides ? [...(event.signalIds ?? [])] : before.signals,
    moves: [...(bound.moves ?? []), moveOf({ event, verdict, owner })],
    ...links,
  };
}

const pickDecided = ({ decidedBy, decidedAt, signals }: SignUpCardState) => ({
  decidedBy,
  decidedAt,
  signals,
});
