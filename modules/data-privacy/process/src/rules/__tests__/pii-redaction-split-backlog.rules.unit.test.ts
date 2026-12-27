import { describe, expect, it } from "vitest";

import { PII_REDACTION_MODEL_SPAN_DEADLINE_MS } from "../pii-redaction-model.rules.ts";
import {
  charactersAheadOf,
  finishesWithin,
  leavesOthersRoom,
  PII_REDACTION_SPLIT_BACKLOG_SHARE,
  PII_REDACTION_SPLIT_ORGANIZATION_RESERVE,
  type QueuedSpan,
  splitBacklogOf,
} from "../pii-redaction-split-backlog.rules.ts";

const span = (order: number, remaining: number): QueuedSpan => ({ order, remaining });

describe("charactersAheadOf", () => {
  describe("given older and newer spans, whatever their organization", () => {
    /** @scenario "Every organization's split spans take the slots oldest first" */
    it("counts the older spans and its own, never a newer one", () => {
      const own = span(1, 300);
      const queued = [span(0, 1_000), own, span(2, 5_000)];

      expect(charactersAheadOf({ span: own, queued })).toBe(1_300);
    });
  });

  describe("when the span is not admitted yet", () => {
    /** @scenario "A long span that cannot finish behind the spans before it goes to the local check before any call" */
    it("counts it as the newest", () => {
      const queued = [span(0, 1_000), span(1, 200)];

      expect(charactersAheadOf({ span: span(2, 500), queued })).toBe(1_700);
    });
  });
});

describe("finishesWithin", () => {
  /** @scenario "A long span that cannot finish behind the spans before it goes to the local check before any call" */
  it("fits what eight slots clear at 2.5 ms a character in its share of the time left", () => {
    const withinMs = PII_REDACTION_MODEL_SPAN_DEADLINE_MS;
    const fitting = Math.floor((withinMs * PII_REDACTION_SPLIT_BACKLOG_SHARE * 8) / 2.5);

    expect(finishesWithin({ characters: fitting, slots: 8, withinMs })).toBe(true);
    expect(finishesWithin({ characters: fitting + 1, slots: 8, withinMs })).toBe(false);
    expect(finishesWithin({ characters: fitting, slots: 4, withinMs })).toBe(false);
  });
});

/** Eight slots for 15 minutes: 2,448,000 characters. */
const BACKLOG = splitBacklogOf({ slots: 8, deadlineMs: PII_REDACTION_MODEL_SPAN_DEADLINE_MS });
const RESERVE = PII_REDACTION_SPLIT_ORGANIZATION_RESERVE;
const HALF = BACKLOG / 2;

/** The most an organization may hold beside `others`, to the character. */
function roomBeside(others: readonly number[]): number {
  let [low, high] = [0, BACKLOG];
  while (low < high) {
    const held = Math.ceil((low + high) / 2);
    if (leavesOthersRoom({ held, others, backlog: BACKLOG })) low = held;
    else high = held - 1;
  }
  return low;
}

describe("leavesOthersRoom", () => {
  describe("given another organization that holds less", () => {
    /** @scenario "One organization's spans leave each other organization on the slots its spans and a reserve" */
    it("leaves it what it holds and the reserve", () => {
      expect(roomBeside([50_000])).toBe(BACKLOG - 50_000 - RESERVE);
    });
  });

  describe("given another organization that filled its room", () => {
    /** @scenario "The room kept for an organization can be used by it while another one floods" */
    it("keeps nothing for the larger holder, so the smaller one can use its reserve", () => {
      const flooded = roomBeside([50_000]);

      expect(roomBeside([flooded])).toBe(50_000 + RESERVE);
    });
  });

  describe("given organizations that hold the same", () => {
    /** @scenario "The room kept for an organization can be used by it while another one floods" */
    it("lets each go ahead by a span, and leaves the others room to catch up", () => {
      const others = Array<number>(20).fill(60_000);

      // 1,260,000 held, over half the backlog, and the next 10,000 of any of them still fit.
      expect(leavesOthersRoom({ held: 70_000, others, backlog: BACKLOG })).toBe(true);
      expect(roomBeside([1_200_000])).toBe(BACKLOG / 2);
    });
  });

  describe("given many other organizations with a small span each", () => {
    /** @scenario "One organization's spans leave each other organization on the slots its spans and a reserve" */
    it("keeps at most half the backlog for them", () => {
      const others = Array<number>(20).fill(10_000);

      expect(roomBeside(others)).toBe(HALF - 200_000);
    });
  });

  describe("given organizations that send spans of any size until each is refused", () => {
    /** The same sizes on every run: a multiplicative generator over a fixed seed. */
    const randomFrom = (seed: number) => {
      let state = seed;
      return (below: number) => {
        state = (state * 48_271) % 2_147_483_647;
        return state % below;
      };
    };

    /** @scenario "The room kept for an organization can be used by it while another one floods" */
    it("never admits past the backlog, and leaves each smaller one its catch-up span", () => {
      for (let seed = 1; seed <= 300; seed++) {
        const random = randomFrom(seed);
        const held = Array.from({ length: 2 + random(24) }, () => 1 + random(60_000));
        for (let turn = 0; turn < 400; turn++) {
          const at = random(held.length);
          const own = (held[at] ?? 0) + 1 + random(turn % 2 ? 10_000 : 300_000);
          const others = held.filter((_, other) => other !== at);
          if (!leavesOthersRoom({ held: own, others, backlog: BACKLOG })) continue;
          held[at] = own;
          expect(held.reduce((sum, one) => sum + one, 0)).toBeLessThanOrEqual(BACKLOG);
          for (const [other, less] of held.entries()) {
            if (less >= own) continue;
            // Up to the reserve, level with the larger one, or half of it when many share the room.
            const next = less + Math.min(RESERVE, own - less, own / 2);
            const rest = held.filter((_, one) => one !== other);
            expect(leavesOthersRoom({ held: next, others: rest, backlog: BACKLOG })).toBe(true);
          }
        }
      }
    });
  });
});
