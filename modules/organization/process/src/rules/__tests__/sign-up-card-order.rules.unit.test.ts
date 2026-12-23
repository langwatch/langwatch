/**
 * @vitest-environment node
 *
 * The card's fold in any arrival order (ADR-228): every permutation of its events leaves one card.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { describe, expect, it } from "vitest";

import { cardNoticeProps } from "../sign-up-card-notice.rules.ts";
import {
  APP,
  T0,
  JORDAN,
  event,
  allowed,
  company,
  fold,
  permutations,
} from "./support/sign-up-card-events.ts";

describe("applyCardEvent in any order", () => {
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

  /** @scenario "Events in any order leave the same card" */
  it("never carries one company's series count to another, in either order", () => {
    const seriesA = event({
      eventKey: "company:a",
      kind: "company",
      occurredAt: T0 + 1_000,
      decision: "unsure",
      decidedBy: "series",
      underReview: true,
      companySeriesCount: 37,
      details: { email: JORDAN, companyName: "acme52116" },
    });
    const orgB = event({
      eventKey: "organisation:b",
      kind: "organisation",
      occurredAt: T0 + 2_000,
      details: { email: JORDAN, organisationName: "Haddad Labs" },
    });
    for (const order of permutations([seriesA, orgB])) {
      expect(cardNoticeProps({ state: fold(order)!, appUrl: APP }).company).toEqual({
        name: "Haddad Labs",
        seriesCount: 0,
      });
    }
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

  /** @scenario "Events in any order leave the same card" */
  it("keeps the latest measured series count for one company, in every order", () => {
    const count = (eventKey: string, occurredAt: number, companySeriesCount: number) =>
      event({
        eventKey,
        kind: "company",
        occurredAt,
        decision: "unsure",
        decidedBy: "series",
        underReview: true,
        companySeriesCount,
        details: { email: JORDAN, companyName: "acme52116" },
      });
    const org = event({
      eventKey: "organisation:same",
      kind: "organisation",
      occurredAt: T0 + 3_000,
      details: { email: JORDAN, companyName: "acme52116" },
    });
    for (const order of permutations([
      count("company:1", T0 + 1_000, 1),
      org,
      count("company:2", T0 + 2_000, 2),
    ])) {
      expect(cardNoticeProps({ state: fold(order)!, appUrl: APP }).company?.seriesCount).toBe(2);
    }
  });

  /** @scenario "Events in any order leave the same card" */
  it("keeps each company's own series count, whichever company is on show, in every order", () => {
    const measuredA = event({
      eventKey: "company:a",
      kind: "company",
      occurredAt: T0 + 1_000,
      decision: "unsure",
      decidedBy: "series",
      underReview: true,
      companySeriesCount: 7,
      details: { email: JORDAN, companyName: "acme52116" },
    });
    const createdB = event({
      eventKey: "organisation:b",
      kind: "organisation",
      occurredAt: T0 + 2_000,
      details: { email: JORDAN, companyName: "globex52116" },
    });
    const createdA = event({
      eventKey: "organisation:a",
      kind: "organisation",
      occurredAt: T0 + 3_000,
      details: { email: JORDAN, companyName: "acme52116" },
    });
    for (const order of permutations([measuredA, createdB, createdA])) {
      expect(cardNoticeProps({ state: fold(order)!, appUrl: APP }).company).toEqual({
        name: "acme52116",
        seriesCount: 7,
      });
    }
  });
});
