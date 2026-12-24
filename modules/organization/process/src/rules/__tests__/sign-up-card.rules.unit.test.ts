/**
 * @vitest-environment node
 *
 * The card's fold and its words (ADR-228): one state per person, the same whatever the order or
 * the redeliveries, drawn in the mock's words.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { describe, expect, it } from "vitest";

import { cardNoticeProps } from "../sign-up-card-notice.rules.ts";
import { applyCardEvent, cardInboxOf, needsFloodCount } from "../sign-up-card.rules.ts";
import { APP, T0, JORDAN, event, allowed, company, fold } from "./support/sign-up-card-events.ts";

describe("cardInboxOf", () => {
  it("finds every alias of one inbox by the same inbox", () => {
    const inbox = cardInboxOf({ email: "riley.chen@mailbox.example" });
    expect(cardInboxOf({ email: "Riley.Chen+lw1@mailbox.example" })).toBe(inbox);
    expect(cardInboxOf({ email: "riley.chen+lw2@mailbox.example" })).toBe(inbox);
    expect(cardInboxOf({ email: "riley.chen@acme.example" })).not.toBe(inbox);
  });
});

describe("applyCardEvent", () => {
  /** @scenario "The same event twice leaves the same message and the same thread" */
  it("folds a redelivered event once", () => {
    const once = fold([allowed, company])!;
    const replay = applyCardEvent({ state: once, event: company, flooding: false });
    expect(replay.changed).toBe(false);
    expect(replay.state).toEqual(once);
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

  /** @scenario "A join through SSO is a line on the person's card" */
  it("shows a card a flood held once single sign-on admits the person, with both lines", () => {
    const refusal = event({
      eventKey: "refused:email:disposable_email:0",
      kind: "refused",
      door: "email",
      refusal: "disposable_email",
    });
    const held = applyCardEvent({ state: null, event: refusal, flooding: true }).state;
    const joined = event({
      eventKey: "joined:org_acme:user_jordan",
      kind: "joined",
      organizationId: "org_acme",
      occurredAt: T0 + 9_000,
      details: { email: JORDAN, organisationName: "ACME" },
    });
    const after = applyCardEvent({ state: held, event: joined, flooding: true }).state;

    expect(after.announcement).toBe("card");
    expect(after.lines.map((line) => line.words)).toHaveLength(2);
    expect(after.lines.at(-1)?.words).toBe("Joined ACME");
  });

  it("gives a card a join opened the joining account's Ops button, in either order", () => {
    const linkedA = event({ eventKey: "linked:a", kind: "linked", userId: "user_a" });
    const join = (userId?: string) =>
      event({
        eventKey: `joined:org_acme:${userId ?? "none"}`,
        kind: "joined",
        organizationId: "org_acme",
        occurredAt: T0 + 9_000,
        ...(userId ? { userId } : {}),
        details: { email: JORDAN, organisationName: "ACME" },
      });
    const opsFor = (state: ReturnType<typeof fold>) =>
      cardNoticeProps({ state: state!, appUrl: APP }).userId;

    expect(opsFor(fold([linkedA, join("user_b")]))).toBe("user_b");
    expect(opsFor(fold([join("user_b"), linkedA]))).toBe("user_b");
    // A join naming no account: whose card it is stays open, so no Ops button.
    expect(opsFor(fold([linkedA, join()]))).toBeNull();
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
