/**
 * @vitest-environment node
 *
 * The card's fold and its words (ADR-228): one state per person, the same whatever the order or
 * the redeliveries, drawn in the mock's words.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { describe, expect, it } from "vitest";

import {
  applyCardEvent,
  cardInboxOf,
  cardNoticeProps,
  needsFloodCount,
  type SignUpCardEvent,
  type SignUpCardState,
} from "../sign-up-card.rules.ts";

const APP = "https://app.langwatch.ai";
const T0 = Date.UTC(2026, 11, 8, 17, 15);
const JORDAN = "jordan.mvx@acme.example";

type EventInput = Partial<SignUpCardEvent> &
  Pick<SignUpCardEvent, "eventKey" | "kind"> & {
    userId?: string;
    organizationId?: string;
  };

/** An event as the lane sees it: ids live in the row's details, never in the event (ADR-228 v4). */
const event = ({ userId, organizationId, details, ...input }: EventInput) =>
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

const allowed = event({
  eventKey: "screened:s1",
  kind: "screened",
  door: "email",
  decision: "allow",
  decidedBy: "score",
  signalIds: [],
  underReview: false,
  userId: "user_jordan",
});
const company = event({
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

function fold(events: readonly SignUpCardEvent[]): SignUpCardState | null {
  let state: SignUpCardState | null = null;
  for (const one of events) state = applyCardEvent({ state, event: one, flooding: false }).state;
  return state;
}

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]];
  return items.flatMap((item, index) =>
    permutations([...items.slice(0, index), ...items.slice(index + 1)]).map((rest) => [
      item,
      ...rest,
    ]),
  );
}

describe("cardInboxOf", () => {
  it("finds every alias of one inbox by the same inbox", () => {
    const inbox = cardInboxOf({ email: "riley.chen@mailbox.example" });
    expect(cardInboxOf({ email: "Riley.Chen+lw1@mailbox.example" })).toBe(inbox);
    expect(cardInboxOf({ email: "riley.chen+lw2@mailbox.example" })).toBe(inbox);
    expect(cardInboxOf({ email: "riley.chen@acme.example" })).not.toBe(inbox);
  });
});

describe("applyCardEvent", () => {
  /** @scenario "A company series holds the card with the pattern count, never the names" */
  it("holds the card for a company series, with the pattern count and Accept and Switch off", () => {
    const props = cardNoticeProps({ state: fold([allowed, company])!, appUrl: APP });
    expect(props).toMatchObject({
      verdict: "held",
      email: JORDAN,
      doors: ["email"],
      decidedBy: { kind: "series" },
      company: { name: "acme52116", seriesCount: 37 },
      userId: "user_jordan",
    });
  });

  /** @scenario "Events in any order leave the same card" */
  it("leaves the same verdict, chips and thread lines in every order", () => {
    const held = fold([allowed, company])!;
    for (const order of permutations([allowed, company])) {
      const state = fold(order)!;
      expect(cardNoticeProps({ state, appUrl: APP })).toEqual(
        cardNoticeProps({ state: held, appUrl: APP }),
      );
      expect(state.lines.map((line) => line.words).toSorted()).toEqual(
        held.lines.map((line) => line.words).toSorted(),
      );
    }
    expect(held.lines.toSorted((a, b) => a.at - b.at).map((line) => line.words)).toEqual([
      "Allowed",
      "Held",
    ]);
  });

  /** @scenario "The card says Refused in enforce and Would be refused in watch" */
  it("shows an existing account the screening would refuse in watch mode as would be refused, not held", () => {
    const watched = event({
      eventKey: "screened:w1",
      kind: "screened",
      door: "existing",
      decision: "refuse",
      decidedBy: "model",
      modelRefuseProbability: 0.93,
      underReview: true,
      mode: "watch",
      userId: "user_jordan",
    });
    const props = cardNoticeProps({ state: fold([watched])!, appUrl: APP });
    expect(props.verdict).toBe("would_be_refused");
  });

  /** @scenario "Events in any order leave the same card" */
  it("orders the door chips by each door's earliest time, however the events arrive", () => {
    const refusedAt = (eventKey: string, door: "email" | "google", occurredAt: number) =>
      event({ eventKey, kind: "refused", door, refusal: "disposable_email", occurredAt });
    const emailFirst = refusedAt("refused:e1", "email", T0 + 1_000);
    const google = refusedAt("refused:g2", "google", T0 + 2_000);
    const emailAgain = refusedAt("refused:e3", "email", T0 + 3_000);
    for (const order of permutations([emailFirst, google, emailAgain])) {
      expect(cardNoticeProps({ state: fold(order)!, appUrl: APP }).doors).toEqual([
        "email",
        "google",
      ]);
    }
  });

  /** @scenario "Events in any order leave the same card" */
  it("leaves the same card for every pair of event kinds in either order", () => {
    const kinds = [
      event({
        eventKey: "refused:1",
        kind: "refused",
        door: "google",
        refusal: "disposable_email",
        occurredAt: T0 - 1_000,
      }),
      event({
        eventKey: "screened:2",
        kind: "screened",
        door: "email",
        decision: "refuse",
        decidedBy: "model",
        modelRefuseProbability: 0.93,
        underReview: true,
        mode: "enforce",
        userId: "user_jordan",
      }),
      event({ eventKey: "linked:2", kind: "linked", occurredAt: T0 + 50, userId: "user_jordan" }),
      event({
        eventKey: "organisation:3",
        kind: "organisation",
        occurredAt: T0 + 500,
        organizationId: "org_1",
        userId: "user_jordan",
        details: { email: JORDAN, organisationName: "acme52116" },
      }),
      event({
        eventKey: "joined:4",
        kind: "joined",
        occurredAt: T0 + 600,
        organizationId: "org_2",
        details: { email: JORDAN, organisationName: "ACME" },
      }),
      event({
        eventKey: "alias:5",
        kind: "alias",
        occurredAt: T0 + 700,
        details: { email: JORDAN, aliasEmail: "jordan.mvx+2@acme.example" },
      }),
      { ...company, occurredAt: T0 + 1_000 },
      event({
        eventKey: "accepted:6",
        kind: "accepted",
        occurredAt: T0 + 2_000,
        userId: "user_jordan",
      }),
      event({
        eventKey: "switched_off:7",
        kind: "switched_off",
        occurredAt: T0 + 3_000,
        userId: "user_jordan",
      }),
    ];
    for (const [i, first] of kinds.entries()) {
      for (const second of kinds.slice(i + 1)) {
        const one = fold([first, second])!;
        const other = fold([second, first])!;
        const pair = `${first.kind} + ${second.kind}`;
        expect(cardNoticeProps({ state: other, appUrl: APP }), pair).toEqual(
          cardNoticeProps({ state: one, appUrl: APP }),
        );
        expect(other.lines.map((line) => line.words).toSorted(), pair).toEqual(
          one.lines.map((line) => line.words).toSorted(),
        );
      }
    }
    const all = fold(kinds)!;
    for (const order of permutations(kinds.slice(1, 7))) {
      expect(
        cardNoticeProps({ state: fold([kinds[0]!, ...order, ...kinds.slice(7)])!, appUrl: APP }),
      ).toEqual(cardNoticeProps({ state: all, appUrl: APP }));
    }
  });

  /** @scenario "Accept and Switch off redraw the card" */
  it("lets a staff decision outrank any screening, older or newer, and keeps who decided", () => {
    const judged = event({
      eventKey: "screened:9",
      kind: "screened",
      door: "email",
      decision: "refuse",
      decidedBy: "model",
      modelRefuseProbability: 0.93,
      underReview: true,
      mode: "enforce",
      occurredAt: T0 + 9_000,
      userId: "user_jordan",
    });
    const accepted = event({
      eventKey: "accepted:9",
      kind: "accepted",
      occurredAt: T0 + 1_000,
      userId: "user_jordan",
    });
    const off = event({
      eventKey: "switched_off:9",
      kind: "switched_off",
      occurredAt: T0 + 2_000,
      userId: "user_jordan",
    });
    for (const order of [
      [judged, accepted],
      [accepted, judged],
    ]) {
      expect(cardNoticeProps({ state: fold(order)!, appUrl: APP })).toMatchObject({
        verdict: "accepted",
        decidedBy: { kind: "model", refuseProbability: 0.93 },
      });
    }
    for (const order of permutations([judged, accepted, off])) {
      expect(cardNoticeProps({ state: fold(order)!, appUrl: APP }).verdict).toBe("switched_off");
    }
  });

  /** @scenario "The card says Refused in enforce and Would be refused in watch" */
  it("reads Would be refused, not Held, for an account watch let in", () => {
    const watched = event({
      eventKey: "screened:w",
      kind: "screened",
      door: "email",
      decision: "refuse",
      decidedBy: "score",
      signalIds: [],
      underReview: false,
      mode: "watch",
      userId: "user_w",
    });
    expect(cardNoticeProps({ state: fold([watched])!, appUrl: APP })).toMatchObject({
      verdict: "would_be_refused",
      userId: "user_w",
    });
  });

  /** @scenario "The same event twice leaves the same message and the same thread" */
  it("folds a redelivered event once", () => {
    const once = fold([allowed, company])!;
    const replay = applyCardEvent({ state: once, event: company, flooding: false });
    expect(replay.changed).toBe(false);
    expect(replay.state).toEqual(once);
  });

  /** @scenario "When the AI judge decided, the card names it with its confidence" */
  it("names the AI judge with its confidence, and holds an old account in red", () => {
    const dana = "dana.pierce.88@acme.example";
    const refused = fold([
      event({
        cardKey: "b".repeat(64),
        eventKey: "screened:s2",
        kind: "screened",
        door: "google",
        decision: "refuse",
        decidedBy: "model",
        modelRefuseProbability: 0.93,
        mode: "enforce",
        details: { email: dana },
      }),
    ])!;
    expect(cardNoticeProps({ state: refused, appUrl: APP })).toMatchObject({
      verdict: "refused",
      doors: ["google"],
      decidedBy: { kind: "model", refuseProbability: 0.93 },
      userId: null,
    });
    const old = fold([
      event({
        eventKey: "screened:s3",
        kind: "screened",
        door: "existing",
        decision: "refuse",
        decidedBy: "model",
        modelRefuseProbability: 0.93,
        underReview: true,
        userId: "user_old",
        mode: "enforce",
      }),
    ])!;
    expect(cardNoticeProps({ state: old, appUrl: APP })).toMatchObject({
      verdict: "held_red",
      doors: ["existing"],
      decidedBy: { kind: "model", refuseProbability: 0.93 },
    });
  });

  /** @scenario "A banned domain is called banned on the card, and the person sees the usual refusal" */
  it("calls a banned domain banned and a throwaway domain trash", () => {
    const refusal = (refusalCode: "banned_domain" | "disposable_email") =>
      cardNoticeProps({
        state: fold([
          event({
            eventKey: `refused:email:${refusalCode}:0`,
            kind: "refused",
            door: "email",
            refusal: refusalCode,
          }),
        ])!,
        appUrl: APP,
      }).decidedBy;
    expect(refusal("banned_domain")).toEqual({ kind: "rule", words: "Banned domain" });
    expect(refusal("disposable_email")).toEqual({ kind: "rule", words: "Trash email" });
  });

  /** @scenario "Google and passkey refusals are posted like the email door's" */
  it("lists every door a refused person tried, once each", () => {
    const state = fold([
      event({
        eventKey: "refused:google:disposable_email:1",
        kind: "refused",
        door: "google",
        refusal: "disposable_email",
      }),
      event({
        eventKey: "refused:passkey:disposable_email:1",
        kind: "refused",
        door: "passkey",
        refusal: "disposable_email",
        occurredAt: T0 + 5,
      }),
      event({
        eventKey: "refused:google:disposable_email:1",
        kind: "refused",
        door: "google",
        refusal: "disposable_email",
      }),
    ])!;
    expect(cardNoticeProps({ state, appUrl: APP }).doors).toEqual(["google", "passkey"]);
    expect(state.lines).toHaveLength(2);
  });

  /** @scenario "A second sign-up for the same inbox is a thread line, not a new card" */
  it("counts alias tries and names each in the thread", () => {
    const riley = "riley.chen@mailbox.example";
    const state = fold([
      event({
        eventKey: "screened:r1",
        kind: "screened",
        door: "email",
        decision: "allow",
        decidedBy: "score",
        signalIds: [],
        userId: "user_riley",
        details: { email: riley },
      }),
      event({
        eventKey: "alias:riley.chen+lw1@mailbox.example",
        kind: "alias",
        occurredAt: T0 + 7,
        details: { email: riley, aliasEmail: "riley.chen+lw1@mailbox.example" },
      }),
      event({
        eventKey: "alias:riley.chen+lw2@mailbox.example",
        kind: "alias",
        occurredAt: T0 + 9,
        details: { email: riley, aliasEmail: "riley.chen+lw2@mailbox.example" },
      }),
    ])!;
    expect(state.email).toBe(riley);
    expect(cardNoticeProps({ state, appUrl: APP })).toMatchObject({
      verdict: "allowed",
      aliasTries: 2,
    });
    expect(state.lines.map((line) => line.words)).toContain(
      "Same inbox: riley.chen+lw1@mailbox.example",
    );
  });

  /** @scenario "A new organisation is a chip and a thread line, not its own post" */
  it("shows a new organisation as a chip and one company line, shared with its company check", () => {
    const state = fold([
      allowed,
      event({
        eventKey: "company:haddad labs",
        kind: "organisation",
        organizationId: "org_1",
        occurredAt: T0 + 60_000,
        details: { email: JORDAN, organisationName: "Haddad Labs" },
      }),
      event({
        eventKey: "company:haddad labs",
        kind: "company",
        decision: "allow",
        decidedBy: "score",
        underReview: false,
        occurredAt: T0 + 61_000,
        details: { email: JORDAN, companyName: "Haddad Labs" },
      }),
    ])!;
    expect(cardNoticeProps({ state, appUrl: APP })).toMatchObject({
      verdict: "allowed",
      company: { name: "Haddad Labs", seriesCount: 0 },
    });
    expect(state.lines.filter((line) => line.words === "Company Haddad Labs")).toHaveLength(1);
  });

  /** @scenario "Accept and Switch off redraw the card" */
  it("redraws a held card as accepted, then switched off, by each event's own time", () => {
    const accepted = event({
      eventKey: "accepted:s1",
      kind: "accepted",
      userId: "user_jordan",
      occurredAt: T0 + 120_000,
    });
    expect(
      cardNoticeProps({ state: fold([company, accepted, allowed])!, appUrl: APP }).verdict,
    ).toBe("accepted");
    const off = event({
      eventKey: "switched_off:user_jordan",
      kind: "switched_off",
      userId: "user_jordan",
      occurredAt: T0 + 180_000,
    });
    expect(
      cardNoticeProps({ state: fold([off, allowed, company, accepted])!, appUrl: APP }).verdict,
    ).toBe("switched_off");
  });

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("holds a refusal that opens a card during a flood, and shows it on a later non-refusal", () => {
    const refusal = event({
      eventKey: "refused:email:disposable_email:0",
      kind: "refused",
      door: "email",
      refusal: "disposable_email",
    });
    const held = applyCardEvent({ state: null, event: refusal, flooding: true }).state;
    expect(held.announcement).toBe("held");
    expect(
      applyCardEvent({ state: held, event: refusal, flooding: false }).state.announcement,
    ).toBe("held");
    const later = applyCardEvent({
      state: { ...held, announcement: "digest" },
      event: allowed,
      flooding: true,
    }).state;
    expect(later.announcement).toBe("card");
    expect(later.lines.map((line) => line.words)).toContain("Refused · Email");
  });

  /** @scenario "Every event for one person edits one message and adds one thread line" */
  it("picks the same decision for two refusals at the same moment, in either order", () => {
    const trash = event({
      eventKey: "refused:email:disposable_email:7",
      kind: "refused",
      door: "email",
      refusal: "disposable_email",
    });
    const limited = event({
      eventKey: "refused:email:caller_rate_limited:7",
      kind: "refused",
      door: "email",
      refusal: "caller_rate_limited",
    });
    const one = fold([trash, limited]);
    const other = fold([limited, trash]);
    expect(one?.decidedBy).toEqual(other?.decidedBy);
    expect(one?.signals).toEqual(other?.signals);
  });

  /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
  it("asks for the flood count when an older allow lands on a held refusal, so it stays held", () => {
    const refusal = event({
      eventKey: "refused:email:disposable_email:1",
      kind: "refused",
      door: "email",
      refusal: "disposable_email",
      occurredAt: T0 + 5_000,
    });
    const held = applyCardEvent({ state: null, event: refusal, flooding: true }).state;
    expect(needsFloodCount({ state: held, event: allowed })).toBe(true);
    expect(applyCardEvent({ state: held, event: allowed, flooding: true }).state.announcement).toBe(
      "held",
    );
  });

  /** @scenario "An existing account the screening holds shows as held on its card" */
  it("opens a held card at the old-account door, and no card for an old account it allowed", () => {
    const old = (decision: "unsure" | "allow", underReview: boolean) =>
      applyCardEvent({
        state: null,
        event: event({
          eventKey: "screened:o1",
          kind: "screened",
          door: "existing",
          decision,
          decidedBy: "score",
          signalIds: [],
          underReview,
          userId: "user_old",
        }),
        flooding: false,
      }).state;
    const held = old("unsure", true);
    expect(held.announcement).toBe("card");
    expect(cardNoticeProps({ state: held, appUrl: APP })).toMatchObject({
      verdict: "held",
      doors: ["existing"],
      userId: "user_old",
    });
    expect(old("allow", false).announcement).toBeNull();
  });

  /** @scenario "The card says Refused in enforce and Would be refused in watch" */
  it("leads with Refused in enforce, Would be refused in watch, and Held in red for one let in", () => {
    const refused = (mode: "enforce" | "watch", userId?: string) =>
      cardNoticeProps({
        state: fold([
          event({
            eventKey: "screened:r",
            kind: "screened",
            door: "email",
            decision: "refuse",
            decidedBy: "score",
            signalIds: [],
            mode,
            userId,
            underReview: userId !== undefined,
          }),
        ])!,
        appUrl: APP,
      }).verdict;
    expect(refused("enforce")).toBe("refused");
    expect(refused("watch")).toBe("would_be_refused");
    expect(refused("enforce", "user_in")).toBe("held_red");
  });

  /** @scenario "A join by invitation is a line on the person's card" */
  it("adds a join as a thread line that leaves the company chip alone", () => {
    const state = fold([
      allowed,
      company,
      event({
        eventKey: "joined:org_acme:user_jordan",
        kind: "joined",
        organizationId: "org_acme",
        occurredAt: T0 + 9_000,
        details: { email: JORDAN, organisationName: "ACME" },
      }),
    ])!;
    expect(state.company?.name).toBe("acme52116");
    expect(state.lines.at(-1)?.words).toBe("Joined ACME");
  });

  it("keeps an organisation event that arrives first, without showing the card yet", () => {
    const org = event({
      eventKey: "company:lw#",
      kind: "organisation",
      organizationId: "org_2",
      details: { email: JORDAN, organisationName: "acme52116" },
    });
    const first = applyCardEvent({ state: null, event: org, flooding: false }).state;
    expect(first.announcement).toBeNull();
    expect(
      applyCardEvent({ state: first, event: allowed, flooding: false }).state.announcement,
    ).toBe("card");
  });
});
