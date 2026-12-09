/**
 * One person's card in #new-signups (ADR-228): a pure fold of card events into the state its
 * message is drawn from. Each event key folds once and the verdict is the latest by each event's
 * own time, so any order or redelivery leaves the same card. Spec: sign-up-cards.feature
 */
import { createHash } from "node:crypto";

import {
  inboxOf,
  type SignUpCardEventRecordedData,
  signUpCardDoorSchema,
  signUpSignalIdSchema,
} from "@langwatch/organization-contract";
import { z } from "zod";

import {
  type CardVerdict,
  DOOR_WORDS,
  REFUSAL_WORDS,
  VERDICT_WORDS,
  verdictSchema,
} from "./sign-up-card-words.rules.ts";
import { reasonOf } from "./sign-up-screening-reason.rules.ts";

/** The personal words one event brings, kept on the card row and never in the event. */
export const signUpCardDetailsSchema = z.object({
  email: z.string().min(1),
  companyName: z.string().min(1).optional(),
  organisationName: z.string().min(1).optional(),
  aliasEmail: z.string().min(1).optional(),
  /** The door as the request named it, where the event's own door is coarser (`social`). */
  door: signUpCardDoorSchema.optional(),
  /** The account and organisation the event names: kept here, never in the event (ADR-228 v4). */
  userId: z.string().min(1).optional(),
  organizationId: z.string().min(1).optional(),
});
export type SignUpCardDetails = z.infer<typeof signUpCardDetailsSchema>;

/** A recorded card event with the details its producer kept for it. */
export type SignUpCardEvent = SignUpCardEventRecordedData &
  Readonly<{ details: SignUpCardDetails }>;

const decidedBySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("rule"), words: z.string().min(1) }),
  z.object({ kind: z.literal("model"), refuseProbability: z.number().min(0).max(1) }),
  z.object({ kind: z.literal("series") }),
  z.object({ kind: z.literal("none") }),
]);

/** One event's verdict and decision, kept so the card can be refolded without some events. */
const moveSchema = z.object({
  key: z.string(),
  word: verdictSchema,
  at: z.number(),
  rank: z.number(),
  userId: z.string().optional(),
  /** Who decided and on what signals; none for a staff decision, which decides nothing. */
  decidedBy: decidedBySchema.optional(),
  signals: z.array(signUpSignalIdSchema).optional(),
});
type Move = z.infer<typeof moveSchema>;

/** Stored as JSON on the card row and parsed on every read (p17). */
export const signUpCardStateSchema = z.object({
  email: z.string().min(1),
  verdict: z
    .object({
      word: verdictSchema,
      at: z.number(),
      rank: z.number(),
      key: z.string().optional(),
      /** The account the verdict's event named: the review buttons act on it. */
      userId: z.string().optional(),
    })
    .nullable(),
  decidedBy: decidedBySchema,
  /** When and how strongly the shown decision was made, so any order picks the same one. */
  decidedAt: z.object({ at: z.number(), rank: z.number(), key: z.string().optional() }).nullable(),
  doors: z.array(z.object({ door: signUpCardDoorSchema, at: z.number() })),
  company: z
    .object({
      name: z.string(),
      seriesCount: z.number().int(),
      at: z.number(),
      /** Each company's latest measured count, by folded name, so any order shows the same. */
      counts: z.record(z.string(), z.object({ seriesCount: z.number().int(), at: z.number() })),
    })
    .nullable(),
  userId: z.string().nullable(),
  lines: z.array(z.object({ key: z.string(), at: z.number(), words: z.string() })),
  appliedKeys: z.array(z.string()),
  /** null not shown yet; `held` waits for the flood digest; `digest` went in one; `card` shown. */
  announcement: z.enum(["held", "digest", "card"]).nullable(),
  /** The verdict the webhook fallback last posted, so it posts again only when it changes. */
  postedVerdict: verdictSchema.nullable(),
  signals: z.array(signUpSignalIdSchema).optional(),
  /** When the card last turned shown or held: the flood counts by it, not by when the row began. */
  announcedAt: z.number().optional(),
  /** The event that last turned it shown or held: each hold's own name, for its digest mark. */
  announcedBy: z.string().optional(),
  /** When the bot last tried to post the card, saved before Slack: a crash's look-back window. */
  postingSince: z.number().optional(),
  /** When the bot last tried the pending thread line, saved before Slack: its look-back window. */
  lineSince: z.number().optional(),
  /** The random key Slack's metadata carries; never the card key, gone with the tombstone. */
  messageKey: z.string().optional(),
  /** Every verdict an event moved to, so erasing one account refolds the rest's (v4 bot review). */
  moves: z.array(moveSchema).optional(),
});
export type SignUpCardState = z.infer<typeof signUpCardStateSchema>;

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

function linesOf(event: SignUpCardEvent, verdict: Verdict | null): SignUpCardState["lines"] {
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

/** A card no event has folded into yet, drawn with this address. */
export const blankCardState = ({ email }: { email: string }): SignUpCardState => ({
  email,
  verdict: null,
  decidedBy: { kind: "none" },
  decidedAt: null,
  doors: [],
  company: null,
  userId: null,
  lines: [],
  appliedKeys: [],
  announcement: null,
  postedVerdict: null,
});

const emptyState = (event: SignUpCardEvent): SignUpCardState =>
  blankCardState({ email: event.details.email });

/** A staff decision outranks any screening whatever its time; otherwise the later one wins. */
type Moment = { at: number; rank: number; key?: string };

/** Staff first, then time, then rank; a tie goes to the larger event key, not arrival order. */
export const later = (a: Moment, b: Moment): boolean => {
  if (isStaff(a.rank) !== isStaff(b.rank)) return isStaff(a.rank);
  if (a.at !== b.at) return a.at > b.at;
  if (a.rank !== b.rank) return a.rank > b.rank;
  return (a.key ?? "") >= (b.key ?? "");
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
    before.company !== null &&
    (at < before.company.at || (at === before.company.at && name < before.company.name));
  const shown = keepsName && before.company ? before.company : { name, at };
  return {
    name: shown.name,
    at: shown.at,
    seriesCount: counts[companyKey(shown.name)]?.seriesCount ?? 0,
    counts,
  };
}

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

/** The verdict and decision an event moved the card to, kept for a refold. */
function moveOf({ event, verdict }: { event: SignUpCardEvent; verdict: Verdict }): Move {
  const { userId } = event.details;
  return {
    key: event.eventKey,
    word: verdict.word,
    at: event.occurredAt,
    rank: verdict.rank,
    ...(userId ? { userId } : {}),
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
      return top && !later(move, top) ? kept : [move];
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
  const at = event.occurredAt;
  const takesVerdict =
    verdict !== null &&
    (before.verdict === null ||
      later({ at, rank: verdict.rank, key: event.eventKey }, before.verdict));
  const doors = doorsAfter({ before, event });
  const company = companyAfter({ before, event });
  const known = new Set(before.lines.map((line) => line.key));
  const lines = [
    ...before.lines,
    ...linesOf(event, verdict).filter((line) => !known.has(line.key)),
  ];
  // Who decided follows the latest screening or refusal by its own time; staff never replace it.
  const decides =
    verdict !== null &&
    !isStaff(verdict.rank) &&
    (before.decidedAt === null ||
      later({ at, rank: verdict.rank, key: event.eventKey }, before.decidedAt));
  const folded: SignUpCardState = {
    ...before,
    verdict: takesVerdict
      ? {
          word: verdict.word,
          at,
          rank: verdict.rank,
          key: event.eventKey,
          ...(event.details.userId ? { userId: event.details.userId } : {}),
        }
      : before.verdict,
    decidedBy: decides ? decidedByOf(event) : before.decidedBy,
    decidedAt: decides ? { at, rank: verdict.rank, key: event.eventKey } : before.decidedAt,
    doors,
    company,
    userId: before.userId ?? event.details.userId ?? null,
    signals: decides ? [...(event.signalIds ?? [])] : before.signals,
    moves: verdict === null ? before.moves : [...(before.moves ?? []), moveOf({ event, verdict })],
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

/** Whether a refusal holds the card's verdict, for the flood count. */
export const isRefusal = (state: SignUpCardState): boolean =>
  state.verdict !== null && ["refused", "would_be_refused"].includes(state.verdict.word);
