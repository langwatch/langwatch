/**
 * @vitest-environment node
 *
 * The card's verdict words (ADR-228): who decided, banned and trash, watch and enforce, and
 * staff decisions.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { describe, expect, it } from "vitest";

import { cardNoticeProps } from "../sign-up-card-notice.rules.ts";
import { applyCardEvent } from "../sign-up-card.rules.ts";
import { APP, T0, JORDAN, event, allowed, company, fold } from "./support/sign-up-card-events.ts";

describe("applyCardEvent verdicts", () => {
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

  /** @scenario "The card says Refused in enforce and Would be refused in watch" */
  it("shows a company refusal in watch mode as would be refused, not held", () => {
    const watched = event({
      eventKey: "company:w",
      kind: "company",
      decision: "refuse",
      decidedBy: "series",
      underReview: true,
      mode: "watch",
      companySeriesCount: 3,
      details: { email: JORDAN, companyName: "acme52116" },
    });
    expect(cardNoticeProps({ state: fold([watched])!, appUrl: APP }).verdict).toBe(
      "would_be_refused",
    );
  });

  /** @scenario "The card says Refused in enforce and Would be refused in watch" */
  it("holds nobody in watch: an unsure screening or company check reads Allowed, with no buttons", () => {
    const unsure = event({
      eventKey: "screened:wu",
      kind: "screened",
      door: "existing",
      decision: "unsure",
      decidedBy: "model",
      underReview: true,
      mode: "watch",
      userId: "user_jordan",
    });
    const companyUnsure = event({
      eventKey: "company:wu",
      kind: "company",
      decision: "unsure",
      decidedBy: "series",
      underReview: true,
      mode: "watch",
      companySeriesCount: 3,
      details: { email: JORDAN, companyName: "acme52116" },
    });
    for (const one of [unsure, companyUnsure]) {
      expect(cardNoticeProps({ state: fold([one])!, appUrl: APP }).verdict).toBe("allowed");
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
});
