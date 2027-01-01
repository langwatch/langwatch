/**
 * The range and the words of traces picked by hand for Test it.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { describe, expect, it } from "vitest";

import { pickedLeftOutOf, pickedTitleOf, pickedWindowOf } from "../picked-test-traces.ts";

const at = (iso: string) => Date.parse(iso);
const NOW = at("2026-12-20T12:00:00Z");
const PICKED = [
  { traceId: "a", occurredAtMs: at("2026-12-03T10:00:00Z"), conversationId: "c1" },
  { traceId: "b", occurredAtMs: at("2026-12-01T10:00:00Z") },
];

describe("given traces picked on different days", () => {
  /** @scenario "The range read holds every picked trace" */
  it("reads from before the first to after the last", () => {
    expect(pickedWindowOf({ picked: PICKED, isConversation: false, now: NOW })).toEqual({
      from: "2026-12-01T09:00:00Z",
      to: "2026-12-03T11:00:00Z",
    });
  });

  /** @scenario "The range read holds every picked trace" */
  it("reads up to now for a conversation, whose last trace may be later", () => {
    expect(pickedWindowOf({ picked: PICKED, isConversation: true, now: NOW })).toMatchObject({
      to: "2026-12-20T12:00:00Z",
    });
  });

  it("names what it lists, and what it leaves out", () => {
    expect(pickedTitleOf({ count: 1, noun: "traces" })).toBe("Your trace");
    expect(pickedTitleOf({ count: 3, noun: "conversations" })).toBe("Your 3 conversations");
    const left = (listed: number | undefined, isConversation = false) =>
      pickedLeftOutOf({ picked: PICKED, listed, isConversation });
    expect(left(2)).toBeUndefined();
    expect(left(undefined)).toBeUndefined();
    expect(left(1)).toMatch(/^1 of them could not be read\. /);
    expect(left(1, true)).toBe("1 of these traces has no conversation id and is left out.");
  });
});
