/**
 * @vitest-environment node
 *
 * Erasing one account from a card its inbox shares (ADR-228 v4 bot review): what leaves the card,
 * what the card reads afterwards, and when the card is tombstoned whole instead.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import { describe, expect, it } from "vitest";

import { type CardForScrub, scrubAccount } from "../sign-up-card-scrub.rules.ts";
import { blankCardState, type SignUpCardState } from "../sign-up-card-state.rules.ts";

const A = { userId: "user_a", email: "riley@mailbox.example" };
const B = { userId: "user_b", email: "riley+qa@mailbox.example" };

const state: SignUpCardState = {
  ...blankCardState({ email: B.email }),
  verdict: { word: "held", at: 3, rank: 1, key: "b-held", userId: B.userId },
  decidedBy: { kind: "rule", words: "Random-looking address" },
  decidedAt: { at: 3, rank: 1, key: "b-held" },
  signals: ["random_address"],
  moves: [
    {
      key: "a-allowed",
      word: "allowed",
      at: 1,
      rank: 1,
      userId: A.userId,
      decidedBy: { kind: "rule", words: "No warning signs" },
      signals: [],
    },
    {
      key: "b-held",
      word: "held",
      at: 3,
      rank: 1,
      userId: B.userId,
      decidedBy: { kind: "rule", words: "Random-looking address" },
      signals: ["random_address"],
    },
  ],
  company: {
    name: "B Labs",
    seriesCount: 4,
    at: 2,
    counts: { "b labs": { seriesCount: 4, at: 2 } },
  },
  userId: B.userId,
  openedFor: B.userId,
  lines: [
    { key: "a-allowed", at: 1, words: "Allowed" },
    { key: "organisation:org_b", at: 2, words: "Company B Labs" },
    { key: "b-held", at: 3, words: "Held" },
    { key: "alias-try", at: 4, words: `Same inbox: ${B.email}` },
  ],
  appliedKeys: ["a-allowed", "b-org", "b-held", "alias-try"],
  announcement: "card",
};

const card: CardForScrub = {
  email: B.email,
  details: {
    "a-allowed": { email: A.email, userId: A.userId },
    "b-org": {
      email: B.email,
      userId: B.userId,
      organisationName: "B Labs",
      organizationId: "org_b",
    },
    "b-held": { email: B.email, userId: B.userId },
    "alias-try": { email: A.email, aliasEmail: B.email, userId: A.userId },
  },
  state,
  userIds: [B.userId, A.userId],
  postedLineKeys: ["a-allowed", "organisation:org_b"],
  pendingLineKey: "b-held",
  scrubbedLineKeys: [],
};

describe("scrubAccount", () => {
  describe("when another account shares the card", () => {
    const outcome = scrubAccount({ card, userId: B.userId, emails: [] });

    /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
    it("drops every detail naming the account, its address or its alias, and keeps the rest", () => {
      expect(outcome).toMatchObject({
        kind: "scrub",
        email: A.email,
        userIds: [A.userId],
        details: { "a-allowed": { email: A.email, userId: A.userId } },
      });
      if (outcome.kind !== "scrub") return;
      expect(Object.keys(outcome.details)).toEqual(["a-allowed"]);
    });

    /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
    it("reads as the remaining account's own events made it, with nothing of the erased one", () => {
      if (outcome.kind !== "scrub") throw new Error("expected a scrub");
      expect(outcome.state).toMatchObject({
        email: A.email,
        userId: A.userId,
        verdict: { word: "allowed", key: "a-allowed", userId: A.userId },
        decidedBy: { kind: "rule", words: "No warning signs" },
        decidedAt: { key: "a-allowed" },
        signals: [],
        company: null,
        lines: [{ key: "a-allowed", at: 1, words: "Allowed" }],
      });
      // Only its marker names the erased address; the card it keeps names none of it.
      const { erasedAddresses, ...card } = outcome;
      expect(erasedAddresses).toEqual([B.email]);
      const kept = JSON.stringify(card);
      for (const gone of [B.userId, B.email, "B Labs", "Random-looking"]) {
        expect(kept).not.toContain(gone);
      }
    });

    /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
    it("makes the erased account's event keys inert and lists its lines for Slack to delete", () => {
      if (outcome.kind !== "scrub") throw new Error("expected a scrub");
      expect(outcome.state.appliedKeys).toEqual(
        expect.arrayContaining(["b-org", "b-held", "alias-try"]),
      );
      expect(outcome.pendingLineKey).toBeNull();
      expect(outcome.scrubbedLineKeys.toSorted()).toEqual(
        ["alias-try", "b-held", "organisation:org_b"].toSorted(),
      );
    });

    /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
    it("makes the keys inert even before the card lane folded anything", () => {
      const scrubbed = scrubAccount({
        card: { ...card, state: null },
        userId: B.userId,
        emails: [],
      });
      if (scrubbed.kind !== "scrub") throw new Error("expected a scrub");
      expect(scrubbed.state).toMatchObject({ email: A.email, verdict: null, lines: [] });
      expect(scrubbed.state.appliedKeys.toSorted()).toEqual(["alias-try", "b-held", "b-org"]);
    });

    /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
    it("finds the account's address from the erasure even when no detail names its id", () => {
      const scrubbed = scrubAccount({
        card: { ...card, details: { ...card.details, refused: { email: B.email } } },
        userId: B.userId,
        emails: [B.email],
      });
      if (scrubbed.kind !== "scrub") throw new Error("expected a scrub");
      expect(Object.keys(scrubbed.details)).toEqual(["a-allowed"]);
    });
  });

  describe("when the erased account brought what the card showed", () => {
    /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
    it("shows the remaining account's company when the erased one's was on the chip", () => {
      const scrubbed = scrubAccount({
        card: {
          ...card,
          details: {
            ...card.details,
            "a-org": { email: A.email, userId: A.userId, organisationName: "A Labs" },
          },
          state: {
            ...state,
            company: {
              name: "B Labs",
              seriesCount: 4,
              at: 2,
              counts: { "b labs": { seriesCount: 4, at: 2 }, "a labs": { seriesCount: 1, at: 1 } },
              names: { "b labs": { name: "B Labs", at: 2 }, "a labs": { name: "A Labs", at: 1 } },
            },
          },
        },
        userId: B.userId,
        emails: [],
      });
      if (scrubbed.kind !== "scrub") throw new Error("expected a scrub");
      expect(scrubbed.state.company).toEqual({
        name: "A Labs",
        seriesCount: 1,
        at: 1,
        counts: { "a labs": { seriesCount: 1, at: 1 } },
        names: { "a labs": { name: "A Labs", at: 1 } },
      });
    });

    /** @scenario "Past 10 refusals in 15 minutes the rest wait for one digest" */
    it("shows the card when the erased account's refusal was all that held it", () => {
      const refusal = { ...state.moves![1]!, word: "would_be_refused" as const };
      const scrubbed = scrubAccount({
        card: {
          ...card,
          state: {
            ...state,
            verdict: { word: "would_be_refused", at: 3, rank: 1, key: "b-held", userId: B.userId },
            moves: [state.moves![0]!, refusal],
            announcement: "held",
          },
        },
        userId: B.userId,
        emails: [],
      });
      if (scrubbed.kind !== "scrub") throw new Error("expected a scrub");
      expect(scrubbed.state).toMatchObject({ verdict: { word: "allowed" }, announcement: "card" });
    });

    it("keeps a card held while the remaining account's own refusal holds it", () => {
      const own = { ...state.moves![0]!, word: "refused" as const };
      const scrubbed = scrubAccount({
        card: {
          ...card,
          state: { ...state, moves: [own, state.moves![1]!], announcement: "held" },
        },
        userId: B.userId,
        emails: [],
      });
      if (scrubbed.kind !== "scrub") throw new Error("expected a scrub");
      expect(scrubbed.state).toMatchObject({ verdict: { word: "refused" }, announcement: "held" });
    });
  });

  describe("when no other account keeps the card", () => {
    /** @scenario "Erasing a person tombstones their card, and cards are swept with the attempts" */
    it("tombstones the card of its only account, or of an erasure that names no account", () => {
      expect(
        scrubAccount({ card: { ...card, userIds: [B.userId] }, userId: B.userId, emails: [] }),
      ).toEqual({ kind: "tombstone" });
      expect(scrubAccount({ card, userId: null, emails: [B.email] })).toEqual({
        kind: "tombstone",
      });
    });

    /** @scenario "Two accounts on one inbox share a card, and erasing one leaves only the other" */
    it("tombstones a shared card when no address of the others is left to show", () => {
      const details = { "b-held": { email: B.email, userId: B.userId } };
      expect(scrubAccount({ card: { ...card, details }, userId: B.userId, emails: [] })).toEqual({
        kind: "tombstone",
      });
    });
  });
});
