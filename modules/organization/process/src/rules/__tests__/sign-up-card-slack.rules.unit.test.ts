/**
 * The pure rules around a card's Slack writes (ADR-228): the look-back window, the stale thread
 * lines, an erased card's removal bookkeeping, and the flood digest's counts and key.
 */
import { describe, expect, it } from "vitest";

import { digestOf, holdKeyOf } from "../sign-up-card-digest.rules.ts";
import { erasedPostsAfter } from "../sign-up-card-notice.rules.ts";
import {
  lookBackWindow,
  removalOutcome,
  staleLineKeys,
  uniqueRefs,
  withoutLines,
} from "../sign-up-card-slack.rules.ts";
import { blankCardState } from "../sign-up-card-state.rules.ts";
import { JORDAN, T0 } from "./support/sign-up-card-events.ts";

const ref = (ts: string) => ({ channel: "C_SIGNUPS", ts });

describe("sign-up card Slack rules", () => {
  describe("when a crashed write is looked for", () => {
    it("looks five minutes either side of its saved time, and up to five past the epoch unsaved", () => {
      const saved = lookBackWindow({ at: T0 });
      expect(saved.since.epochMilliseconds).toBe(T0 - 5 * 60_000);
      expect(saved.until.epochMilliseconds).toBe(T0 + 5 * 60_000);
      const unsaved = lookBackWindow({ at: undefined });
      expect(unsaved.since.epochMilliseconds).toBe(0);
      expect(unsaved.until.epochMilliseconds).toBe(5 * 60_000);
    });
  });

  describe("when a scrub leaves lines in Slack the state no longer holds", () => {
    it("takes out the scrubbed and the stale ones, and forgets them on the row", () => {
      const state = {
        ...blankCardState({ email: JORDAN }),
        lines: [{ key: "a", at: 1, words: "x" }],
      };
      const row = { postedLineKeys: ["a", "b"], pendingLineKey: "c", scrubbedLineKeys: ["d"] };
      const lineKeys = staleLineKeys({ row, state });
      expect(lineKeys).toEqual(["d", "b", "c"]);
      expect(withoutLines({ row, lineKeys })).toEqual({
        postedLineKeys: ["a"],
        pendingLineKey: null,
        scrubbedLineKeys: [],
      });
    });
  });

  describe("when an erased card's messages are removed", () => {
    it("keeps a found message it could not remove, and forgets only the leftovers it removed", () => {
      const [left, stuck, found] = [ref("1"), ref("2"), ref("3")];
      expect(removalOutcome({ leftovers: [left, stuck], failed: [stuck, found] })).toEqual({
        lost: [found],
        removed: [left],
      });
    });

    it("tries each message once, however often the leftovers and the search name it", () => {
      const [a, b] = [ref("1"), ref("2")];
      expect(uniqueRefs({ refs: [a, b, { ...a }, ref("2")] })).toEqual([a, b]);
      // A copy of a leftover that failed is that leftover: kept, not also removed.
      expect(removalOutcome({ leftovers: [a, b], failed: [{ ...a }] })).toEqual({
        lost: [],
        removed: [b],
      });
    });

    it("keeps a message or a search added after the run read the card", () => {
      const search = { messageKey: "k", postingSince: T0 };
      const kept = { search, leftovers: [ref("1"), ref("2")] };
      expect(erasedPostsAfter({ kept, handled: { search, leftovers: [ref("1")] } })).toEqual([
        { search: null, leftovers: [ref("2")] },
      ]);
      expect(
        erasedPostsAfter({ kept, handled: { search: null, leftovers: kept.leftovers } }),
      ).toEqual([{ search, leftovers: [] }]);
      expect(erasedPostsAfter({ kept, handled: kept })).toEqual([]);
    });
  });

  describe("when held refusals are digested", () => {
    it("counts refused and would-be-refused apart, and keys the digest by its holds in any order", () => {
      const held = (word: "refused" | "would_be_refused", cardKey: string) => ({
        cardKey,
        state: {
          ...blankCardState({ email: JORDAN }),
          verdict: { word, at: 1, rank: 1, key: "e" },
          announcedBy: "e",
          signals: ["random_address" as const],
        },
      });
      const cards = [
        held("refused", "a"),
        held("would_be_refused", "b"),
        { cardKey: "c", state: null },
      ];
      const digest = digestOf({ held: cards });
      expect(digest).toMatchObject({ refused: 1, wouldBeRefused: 1 });
      expect(digest.reasons).toEqual([{ reason: expect.any(String), count: 2 }]);
      expect(digest.marks).toEqual([
        { cardKey: "a", holdKey: "a@e" },
        { cardKey: "b", holdKey: "b@e" },
      ]);
      expect(digestOf({ held: cards.toReversed() }).digestKey).toBe(digest.digestKey);
      expect(holdKeyOf({ cardKey: "c", state: null })).toBe("c@");
    });
  });
});
