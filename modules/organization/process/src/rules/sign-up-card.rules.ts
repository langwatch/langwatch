/**
 * One person's card in #new-signups (ADR-228): a pure fold of card events into the state its
 * message is drawn from. Each event key folds once and the verdict is the latest by each event's
 * own time, so any order or redelivery leaves the same card. Spec: sign-up-cards.feature
 */
import { createHash } from "node:crypto";

import { inboxOf } from "@langwatch/organization-contract";

import {
  blankCardState,
  type Move,
  type SignUpCardDetails,
  type SignUpCardEvent,
  type SignUpCardState,
} from "./sign-up-card-state.rules.ts";
import {
  type CardVerdict,
  DOOR_WORDS,
  REFUSAL_WORDS,
  VERDICT_WORDS,
} from "./sign-up-card-words.rules.ts";
import { reasonOf } from "./sign-up-screening-reason.rules.ts";

/** A key that names a person's words without carrying them: for event keys and Slack metadata. */
export function hashedKey(...parts: readonly string[]): string {
  return createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 32);
}

/** How long a card, its tombstone and its events live (ADR-228): swept or expired after it. */
export const CARD_RETENTION_DAYS = 90;

/** An erased inbox's tombstone: refuses a new card for it until the 90-day sweep (ADR-228 v4). */
export function erasedInboxOf({ inbox }: { inbox: string }): string {
  return `erased:${createHash("sha256").update(inbox).digest("hex")}`;
}

/** The inbox a card is found by: every alias of one inbox shares it. Kept on the row only. */
export function cardInboxOf({ email }: { email: string }): string {
  const inbox = inboxOf({ email });
  return inbox.kind === "inbox" ? inbox.inbox : email.trim().toLowerCase();
}

/** Same moment: a review beats a company check, which beats a screening, which beats a refusal. */
const RANK = { refused: 0, screened: 1, company: 2, review: 3 } as const;

type Verdict = Readonly<{ word: CardVerdict; rank: number }>;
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

const isStaff = (rank: number): boolean => rank === RANK.review;

function verdictMoveOf(event: SignUpCardEvent): VerdictMove {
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

function decidedByOf(event: SignUpCardEvent): SignUpCardState["decidedBy"] {
  if (event.kind === "refused" && event.refusal) {
    return { kind: "rule", words: REFUSAL_WORDS[event.refusal] };
  }
  if (event.decidedBy === "model" && event.modelRefuseProbability !== undefined) {
    return { kind: "model", refuseProbability: event.modelRefuseProbability };
  }
  if (event.decidedBy === "series") return { kind: "series" };
  return { kind: "rule", words: reasonOf(event.signalIds ?? []) };
}

function linesOf({
  event,
  verdict,
}: {
  event: SignUpCardEvent;
  verdict: Verdict | null;
}): SignUpCardState["lines"] {
  const at = event.occurredAt;
  const key = event.eventKey;
  switch (event.kind) {
    case "refused":
      return [{ key, at, words: `Refused · ${DOOR_WORDS[event.door ?? "email"]}` }];
    case "alias":
      return [{ key, at, words: `Same inbox: ${event.details.aliasEmail ?? event.details.email}` }];
    case "joined":
      return [{ key, at, words: `Joined ${event.details.organisationName ?? "an organisation"}` }];
    case "organisation": {
      // One line per organisation, by its id: two companies with one name are two lines.
      const name = event.details.organisationName ?? "an organisation";
      return [
        {
          key: `organisation:${event.details.organizationId ?? key}`,
          at,
          words: `Company ${name}`,
        },
      ];
    }
    case "company":
      // The company's name is the chip and its organisation's line; a check adds only a hold.
      return verdict ? [{ key, at, words: VERDICT_WORDS[verdict.word] }] : [];
    case "linked":
      return [];
    default:
      return verdict ? [{ key, at, words: VERDICT_WORDS[verdict.word] }] : [];
  }
}

/** Whether this event may show a card nobody has seen yet (ADR-228 decision 10). */
function opens(event: SignUpCardEvent): boolean {
  switch (event.kind) {
    case "refused":
    case "joined":
    case "alias":
      return true;
    case "screened":
      return event.door !== "existing" || event.underReview === true;
    case "company":
      return event.underReview === true;
    default:
      return false;
  }
}

/** A refusal opening a card while refusals flood waits for the digest; anything else shows it. */
function announcementAfter({
  state,
  event,
  flooding,
}: {
  state: SignUpCardState;
  event: SignUpCardEvent;
  flooding: boolean;
}): SignUpCardState["announcement"] {
  if (event.kind === "digested") {
    return state.announcement === "held" ? "digest" : state.announcement;
  }
  if (state.announcement === "card" || !opens(event)) return state.announcement;
  const refusal =
    state.verdict !== null && ["refused", "would_be_refused"].includes(state.verdict.word);
  // A confirmed join shows the card: the person is in, so the flood no longer speaks for them.
  if (refusal && flooding && event.kind !== "joined") return "held";
  return "card";
}

/** Whether folding this event needs the flood count, so a caller reads it only then. */
export function needsFloodCount({
  state,
  event,
}: {
  state: SignUpCardState | null;
  event: SignUpCardEvent;
}): boolean {
  if (state?.appliedKeys.includes(event.eventKey)) return false;
  if (state?.announcement === "card" || !opens(event)) return false;
  // A refusal already on the card may stay the verdict when an older event lands (ADR-228 v4).
  const refusalKept = state ? isRefusal(state) : false;
  return refusalKept || event.kind === "refused" || event.decision === "refuse";
}

const emptyState = (event: SignUpCardEvent): SignUpCardState =>
  blankCardState({ email: event.details.email });

/** A staff decision outranks any screening whatever its time; otherwise the later one wins. */
type Moment = { at: number; rank: number; key?: string };

/** Staff first, then time, then rank; a tie goes to the larger event key, not arrival order. */
export const later = ({ candidate, current }: { candidate: Moment; current: Moment }): boolean => {
  if (isStaff(candidate.rank) !== isStaff(current.rank)) return isStaff(candidate.rank);
  if (candidate.at !== current.at) return candidate.at > current.at;
  if (candidate.rank !== current.rank) return candidate.rank > current.rank;
  return (candidate.key ?? "") >= (current.key ?? "");
};

/** Each door once, at its earliest own time, in that order whatever the delivery order. */
function doorsAfter({
  before,
  event,
}: {
  before: SignUpCardState;
  event: SignUpCardEvent;
}): SignUpCardState["doors"] {
  const door = event.details.door ?? event.door;
  if (!door) return before.doors;
  const known = before.doors.find((one) => one.door === door);
  if (known && known.at <= event.occurredAt) return before.doors;
  return [
    ...before.doors.filter((one) => one.door !== door),
    { door, at: event.occurredAt },
  ].toSorted((a, b) => a.at - b.at || a.door.localeCompare(b.door));
}

/** The company a founding event names, the latest by its own time; any other event keeps it. */
function companyAfter({
  before,
  event,
}: {
  before: SignUpCardState;
  event: SignUpCardEvent;
}): SignUpCardState["company"] {
  if (event.kind !== "company" && event.kind !== "organisation") return before.company;
  const name = event.details.companyName ?? event.details.organisationName;
  if (!name) return before.company;
  const at = event.occurredAt;
  const counts = { ...before.company?.counts };
  const measured = event.companySeriesCount;
  const kept = counts[companyKey(name)];
  if (measured !== undefined && measuredLater({ at, measured, kept })) {
    counts[companyKey(name)] = { seriesCount: measured, at };
  }
  const keepsName =
    before.company !== null && showsOver({ one: before.company, than: { name, at } });
  const shown = keepsName && before.company ? before.company : { name, at };
  const seen = before.company?.names?.[companyKey(name)];
  const names = {
    ...before.company?.names,
    ...(seen && showsOver({ one: seen, than: { name, at } })
      ? {}
      : { [companyKey(name)]: { name, at } }),
  };
  return {
    name: shown.name,
    at: shown.at,
    seriesCount: counts[companyKey(shown.name)]?.seriesCount ?? 0,
    counts,
    names,
  };
}

type Named = { name: string; at: number };

/** Whether the chip shows `one` over `than`: the later by its own time, a tie to the larger name. */
export const showsOver = ({ one, than }: { one: Named; than: Named }): boolean =>
  one.at > than.at || (one.at === than.at && one.name > than.name);

const companyKey = (name: string): string => name.trim().toLowerCase();

/** Whether a measured count replaces the kept one: later, or larger at the same instant. */
function measuredLater({
  at,
  measured,
  kept,
}: {
  at: number;
  measured: number;
  kept: { seriesCount: number; at: number } | undefined;
}): boolean {
  if (!kept || at > kept.at) return true;
  return at === kept.at && measured > kept.seriesCount;
}

/** The account and screening an event belongs to: its own, else its screening's link. */
function ownerOf({ before, event }: { before: SignUpCardState; event: SignUpCardEvent }) {
  const { userId, screeningId } = event.details;
  const owner = userId ?? (screeningId ? before.links?.[screeningId] : undefined);
  return { ...(owner ? { userId: owner } : {}), ...(screeningId ? { screeningId } : {}) };
}

type Owned = { userId?: string; screeningId?: string };

/** A link names its screening's account: that screening's moves and verdict take it, no other. */
function boundBy({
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
function moveOf({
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

/** Folds one event; a key already folded changes nothing. */
export function applyCardEvent({
  state,
  event,
  flooding,
  foldedAt = event.occurredAt,
}: {
  state: SignUpCardState | null;
  event: SignUpCardEvent;
  flooding: boolean;
  /** When the lane folds it: the flood window is wall-clock time, not the event's own time. */
  foldedAt?: number;
}): { state: SignUpCardState; changed: boolean } {
  const before = state ?? emptyState(event);
  if (before.appliedKeys.includes(event.eventKey)) return { state: before, changed: false };
  const move = verdictMoveOf(event);
  const verdict = move.word === "unchanged" ? null : move;
  const owner = ownerOf({ before, event });
  const bound = boundBy({ before, event });
  const at = event.occurredAt;
  const takesVerdict =
    verdict !== null &&
    (before.verdict === null ||
      later({
        candidate: { at, rank: verdict.rank, key: event.eventKey },
        current: before.verdict,
      }));
  const doors = doorsAfter({ before, event });
  const company = companyAfter({ before, event });
  const known = new Set(before.lines.map((line) => line.key));
  const lines = [
    ...before.lines,
    ...linesOf({ event, verdict }).filter((line) => !known.has(line.key)),
  ];
  // Who decided follows the latest screening or refusal by its own time; staff never replace it.
  const decides =
    verdict !== null &&
    !isStaff(verdict.rank) &&
    (before.decidedAt === null ||
      later({
        candidate: { at, rank: verdict.rank, key: event.eventKey },
        current: before.decidedAt,
      }));
  const folded: SignUpCardState = {
    ...before,
    verdict: takesVerdict
      ? {
          word: verdict.word,
          at,
          rank: verdict.rank,
          key: event.eventKey,
          ...owner,
        }
      : bound.verdict,
    decidedBy: decides ? decidedByOf(event) : before.decidedBy,
    decidedAt: decides ? { at, rank: verdict.rank, key: event.eventKey } : before.decidedAt,
    doors,
    company,
    userId: before.userId ?? event.details.userId ?? null,
    signals: decides ? [...(event.signalIds ?? [])] : before.signals,
    moves:
      verdict === null ? bound.moves : [...(bound.moves ?? []), moveOf({ event, verdict, owner })],
    ...(bound.links ? { links: bound.links } : {}),
    lines,
    appliedKeys: [...before.appliedKeys, event.eventKey],
  };
  const announcement = announcementAfter({ state: folded, event, flooding });
  const turned = announcement !== before.announcement && announcement !== "digest";
  return {
    state: {
      ...folded,
      announcement,
      ...(turned ? { announcedAt: foldedAt, announcedBy: event.eventKey } : {}),
    },
    changed: true,
  };
}

/**
 * One event key's details after another producer's: what is kept stays, only missing fields are
 * added (the door's provider and the screening's account share a key). Null when nothing changes.
 */
export function detailsAfter({
  kept,
  details,
}: {
  kept: SignUpCardDetails | undefined;
  details: SignUpCardDetails;
}): SignUpCardDetails | null {
  if (!kept) return details;
  const next = { ...details, ...kept };
  return Object.keys(next).length === Object.keys(kept).length ? null : next;
}

/** Whether a refusal holds the card's verdict, for the flood count. */
export const isRefusal = (state: SignUpCardState): boolean =>
  state.verdict !== null && ["refused", "would_be_refused"].includes(state.verdict.word);
