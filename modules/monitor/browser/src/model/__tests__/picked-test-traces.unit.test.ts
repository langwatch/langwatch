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
  it("reads from 3 days before the first, as a live check does, to after the last", () => {
    expect(pickedWindowOf({ picked: PICKED, isConversation: false, now: NOW })).toEqual({
      from: "2026-11-28T10:00:00Z",
      to: "2026-12-03T11:00:00Z",
    });
  });

  /** @scenario "The range read holds every picked trace" */
  it("reads from 7 days before up to now for a conversation, as a live check does", () => {
    expect(pickedWindowOf({ picked: PICKED, isConversation: true, now: NOW })).toEqual({
      from: "2026-11-24T10:00:00Z",
      to: "2026-12-20T12:00:00Z",
    });
  });

  /** @scenario "The range read holds every picked trace" */
  it("reads 90 days at most", () => {
    const now = at("2027-02-28T12:00:00Z");
    expect(pickedWindowOf({ picked: PICKED, isConversation: true, now })).toEqual({
      from: "2026-11-30T12:00:00Z",
      to: "2027-02-28T12:00:00Z",
    });
  });

  /** @scenario "The range read holds every picked trace" */
  it("names what it lists, and what it leaves out", () => {
    expect(pickedTitleOf({ count: 1, noun: "traces" })).toBe("Your trace");
    expect(pickedTitleOf({ count: 3, noun: "conversations" })).toBe("Your 3 conversations");
    const left = (listed: number | undefined, isConversation = false) =>
      pickedLeftOutOf({ picked: PICKED, listed, isConversation });
    expect(left(2)).toBeUndefined();
    expect(left(undefined)).toBeUndefined();
    expect(left(1)).toBe(
      "1 of them could not be read. It may be deleted, older than 90 days or than the project keeps traces, or left out by the query's LIMIT.",
    );
    expect(left(0)).toMatch(/^2 of them could not be read\. They may be /);
    expect(left(1, true)).toBe("1 of these traces has no conversation id and is left out.");
  });
});
