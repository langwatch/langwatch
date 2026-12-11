/**
 * Erasing one account from a card its inbox shares with others (ADR-228 v4 bot review): the
 * account's details, lines and addresses leave the card, which stays live for the rest. The
 * card's only account tombstones it instead. Spec: sign-up-cards.feature
 */
import {
  blankCardState,
  type SignUpCardDetails,
  type SignUpCardState,
} from "./sign-up-card-state.rules.ts";
import { decisionOf } from "./sign-up-card-verdict.rules.ts";
import { showsOver } from "./sign-up-card.rules.ts";

/** What the scrub reads of a live card. */
export type CardForScrub = Readonly<{
  email: string;
  details: Readonly<Record<string, SignUpCardDetails>>;
  state: SignUpCardState | null;
  userIds: readonly string[];
  postedLineKeys: readonly string[];
  pendingLineKey: string | null;
  scrubbedLineKeys: readonly string[];
}>;

/** The card without the account, or a tombstone when no other account keeps it. */
export type ScrubOutcome =
  | Readonly<{ kind: "tombstone" }>
  | Readonly<{
      kind: "scrub";
      email: string;
      details: Record<string, SignUpCardDetails>;
      state: SignUpCardState;
      userIds: string[];
      pendingLineKey: string | null;
      scrubbedLineKeys: string[];
      /** The account's addresses, folded: each gets a marker so an event naming it is refused. */
      erasedAddresses: string[];
    }>;

const folded = (value: string): string => value.trim().toLowerCase();

const namesOf = (entries: readonly SignUpCardDetails[]): Set<string> =>
  new Set(
    entries.flatMap((one) =>
      [one.companyName, one.organisationName].flatMap((name) => (name ? [folded(name)] : [])),
    ),
  );

const without = <T>(record: Record<string, T>, gone: ReadonlySet<string>): Record<string, T> =>
  Object.fromEntries(Object.entries(record).filter(([name]) => !gone.has(name)));

/** The company chip without a name only the erased account brought: the next one shows. */
function companyWithout({
  company,
  gone,
}: {
  company: SignUpCardState["company"];
  gone: ReadonlySet<string>;
}): SignUpCardState["company"] {
  if (company === null) return null;
  const counts = without(company.counts, gone);
  const names = company.names && without(company.names, gone);
  const kept = { counts, ...(names ? { names } : {}) };
  if (!gone.has(folded(company.name))) return { ...company, ...kept };
  const next = Object.values(names ?? {}).reduce<{ name: string; at: number } | null>(
    (best, one) => (best && showsOver({ one: best, than: one }) ? best : one),
    null,
  );
  if (!next) return null;
  return { ...next, seriesCount: counts[folded(next.name)]?.seriesCount ?? 0, ...kept };
}

/** A card held for the flood shows once no refusal holds it (ADR-228: anything else is shown). */
function announcementAfter({
  announcement,
  verdict,
}: {
  announcement: SignUpCardState["announcement"];
  verdict: SignUpCardState["verdict"];
}): SignUpCardState["announcement"] {
  const refusal = verdict !== null && ["refused", "would_be_refused"].includes(verdict.word);
  return (announcement === "held" || announcement === "digest") && verdict !== null && !refusal
    ? "card"
    : announcement;
}

type Entry = readonly [string, SignUpCardDetails];

/** The account's details apart from the rest, by its id or any of its addresses. */
function partition({
  details,
  userId,
  emails,
}: {
  details: CardForScrub["details"];
  userId: string;
  emails: readonly string[];
}): { kept: Entry[]; dropped: Entry[]; addresses: Set<string> } {
  const entries = Object.entries(details);
  const addresses = new Set([
    ...emails.map(folded),
    ...entries.flatMap(([, one]) => (one.userId === userId ? [folded(one.email)] : [])),
  ]);
  const theirs = (one: SignUpCardDetails): boolean =>
    one.userId === userId ||
    addresses.has(folded(one.email)) ||
    (one.aliasEmail !== undefined && addresses.has(folded(one.aliasEmail)));
  return {
    kept: entries.filter(([, one]) => !theirs(one)).toSorted(([a], [b]) => a.localeCompare(b)),
    dropped: entries.filter(([, one]) => theirs(one)),
    addresses,
  };
}

/** The line keys the dropped details put on the card: their own, and their organisations'. */
function goneLineKeys({ kept, dropped }: { kept: Entry[]; dropped: Entry[] }): Set<string> {
  const keptOrganisations = new Set(kept.map(([, one]) => one.organizationId));
  return new Set([
    ...dropped.map(([key]) => key),
    ...dropped.flatMap(([, one]) =>
      one.organizationId && !keptOrganisations.has(one.organizationId)
        ? [`organisation:${one.organizationId}`]
        : [],
    ),
  ]);
}

/** A remaining account's address, else any remaining address the erased account never had. */
function replacementOf({
  kept,
  remaining,
  addresses,
}: {
  kept: Entry[];
  remaining: readonly string[];
  addresses: ReadonlySet<string>;
}): string[] {
  const shown = kept.filter(([, one]) => !addresses.has(folded(one.email)));
  const linked = shown.filter(([, one]) => one.userId && remaining.includes(one.userId));
  return [...linked, ...shown].slice(0, 1).map(([, one]) => one.email);
}

const linksWithout = ({ links, userId }: { links: Record<string, string>; userId: string }) =>
  Object.fromEntries(Object.entries(links).filter(([, linked]) => linked !== userId));

/** The state without the account: its lines, its moves and their verdict gone, its keys inert. */
function stateWithout({
  state,
  userId,
  remaining,
  gone,
  goneNames,
  droppedKeys,
  swap,
}: {
  state: SignUpCardState;
  userId: string;
  remaining: readonly string[];
  gone: ReadonlySet<string>;
  goneNames: ReadonlySet<string>;
  droppedKeys: readonly string[];
  swap: (email: string) => string;
}): SignUpCardState {
  const moves = (state.moves ?? []).filter((move) => !gone.has(move.key) && move.userId !== userId);
  const decision = decisionOf({ moves });
  return {
    ...state,
    ...decision,
    announcement: announcementAfter({
      announcement: state.announcement,
      verdict: decision.verdict,
    }),
    moves,
    ...(state.links ? { links: linksWithout({ links: state.links, userId }) } : {}),
    email: swap(state.email),
    userId: state.userId === userId ? (remaining[0] ?? null) : state.userId,
    ...(state.openedFor === userId ? { openedFor: null } : {}),
    company: companyWithout({ company: state.company, gone: goneNames }),
    lines: state.lines.filter((line) => !gone.has(line.key)),
    // Applied, so an event of the account still queued folds as nothing (its details are gone).
    appliedKeys: [...new Set([...state.appliedKeys, ...droppedKeys])],
  };
}

/** Removes `userId`, and every detail naming it or one of its `emails`, from a live card. */
export function scrubAccount({
  card,
  userId,
  emails,
}: {
  card: CardForScrub;
  userId: string | null;
  emails: readonly string[];
}): ScrubOutcome {
  const remaining = card.userIds.filter((one) => one !== userId);
  if (userId === null || remaining.length === 0) return { kind: "tombstone" };
  const { kept, dropped, addresses } = partition({ details: card.details, userId, emails });
  const [replacement] = replacementOf({ kept, remaining, addresses });
  if (replacement === undefined) return { kind: "tombstone" };
  const gone = goneLineKeys({ kept, dropped });
  const keptNames = namesOf(kept.map(([, one]) => one));
  const goneNames = new Set(
    [...namesOf(dropped.map(([, one]) => one))].filter((name) => !keptNames.has(name)),
  );
  const swap = (email: string): string => (addresses.has(folded(email)) ? replacement : email);
  const { state, pendingLineKey } = card;
  const lineKeys = [
    ...(state?.lines.map((line) => line.key) ?? []),
    ...card.postedLineKeys,
    ...(pendingLineKey === null ? [] : [pendingLineKey]),
  ];
  return {
    kind: "scrub",
    email: swap(card.email),
    details: Object.fromEntries(kept),
    state: stateWithout({
      state: state ?? blankCardState({ email: replacement }),
      userId,
      remaining,
      gone,
      goneNames,
      droppedKeys: dropped.map(([key]) => key),
      swap,
    }),
    userIds: remaining,
    pendingLineKey: pendingLineKey !== null && gone.has(pendingLineKey) ? null : pendingLineKey,
    scrubbedLineKeys: [
      ...new Set([...card.scrubbedLineKeys, ...lineKeys.filter((key) => gone.has(key))]),
    ],
    erasedAddresses: [...addresses],
  };
}
