import { describe, expect, it } from "vitest";

import { PII_REDACTION_MODEL_SPAN_DEADLINE_MS } from "../pii-redaction-model.rules.ts";
import {
  charactersAheadOf,
  finishesWithin,
  PII_REDACTION_SPLIT_BACKLOG_SHARE,
  type QueuedSpan,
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
    /** @scenario "A long span that cannot finish behind the spans before it goes to Presidio before any call" */
    it("counts it as the newest", () => {
      const queued = [span(0, 1_000), span(1, 200)];

      expect(charactersAheadOf({ span: span(2, 500), queued })).toBe(1_700);
    });
  });
});

describe("finishesWithin", () => {
  /** @scenario "A long span that cannot finish behind the spans before it goes to Presidio before any call" */
  it("fits what eight slots clear at 2.5 ms a character in its share of the time left", () => {
    const withinMs = PII_REDACTION_MODEL_SPAN_DEADLINE_MS;
    const fitting = Math.floor((withinMs * PII_REDACTION_SPLIT_BACKLOG_SHARE * 8) / 2.5);

    expect(finishesWithin({ characters: fitting, slots: 8, withinMs })).toBe(true);
    expect(finishesWithin({ characters: fitting + 1, slots: 8, withinMs })).toBe(false);
    expect(finishesWithin({ characters: fitting, slots: 4, withinMs })).toBe(false);
  });
});
