/** Card events and folds the sign-up card rule tests share (ADR-228). */
import { type SignUpCardEvent, type SignUpCardState } from "../../sign-up-card-state.rules.ts";
import { applyCardEvent } from "../../sign-up-card.rules.ts";

export const APP = "https://app.langwatch.ai";
export const T0 = Date.UTC(2026, 11, 8, 17, 15);
export const JORDAN = "jordan.mvx@acme.example";

export type EventInput = Partial<SignUpCardEvent> &
  Pick<SignUpCardEvent, "eventKey" | "kind"> & {
    userId?: string;
    organizationId?: string;
  };

/** An event as the lane sees it: ids live in the row's details, never in the event (ADR-228 v4). */
export const event = ({ userId, organizationId, details, ...input }: EventInput) =>
  ({
    cardKey: "a".repeat(64),
    occurredAt: T0,
    ...input,
    details: {
      email: JORDAN,
      ...details,
      ...(userId ? { userId } : {}),
      ...(organizationId ? { organizationId } : {}),
    },
  }) as SignUpCardEvent;

export const allowed = event({
  eventKey: "screened:s1",
  kind: "screened",
  door: "email",
  decision: "allow",
  decidedBy: "score",
  signalIds: [],
  underReview: false,
  userId: "user_jordan",
});
export const company = event({
  eventKey: "company:lw#",
  kind: "company",
  occurredAt: T0 + 1_000,
  decision: "unsure",
  decidedBy: "series",
  underReview: true,
  userId: "user_jordan",
  companySeriesCount: 37,
  details: { email: JORDAN, companyName: "acme52116" },
});

export function fold(events: readonly SignUpCardEvent[]): SignUpCardState | null {
  let state: SignUpCardState | null = null;
  for (const one of events) state = applyCardEvent({ state, event: one, flooding: false }).state;
  return state;
}

export function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
      item,
      ...rest,
    ]),
  );
}
