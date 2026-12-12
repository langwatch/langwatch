/**
 * The limits on what a hook reports it changed (ADR-234), at their edges.
 *
 * @see modules/agent/specs/scenario-hooks-protocol.feature
 */
import { describe, expect, it } from "vitest";

import { utf8ByteLength } from "../connected-agent.constants.ts";
import { changesSchema, checkChangesLimits } from "../connected-agent.protocol.ts";

const EMOJI = "\u{1F600}";

/** 32 lines of 500 characters and one of `last`: 16,384 bytes as JSON when `last` is 284. */
function changesOfJsonBytes(last: number): string[] {
  return [...Array.from({ length: 32 }, () => "x".repeat(500)), "x".repeat(last)];
}

function limitOf(changes: string[]): string | undefined {
  const checked = changesSchema.safeParse(changes);
  return checked.success ? undefined : checked.error.issues[0]?.message;
}

describe("changesSchema", () => {
  describe("when the changes sit exactly at each limit", () => {
    /** @scenario "The changes limits hold at their edges, counting characters and UTF-8 bytes" */
    it("accepts 50 lines, a line of 500 characters and 16 KiB in all", () => {
      expect(limitOf(Array.from({ length: 50 }, (_, line) => `Change ${line}`))).toBeUndefined();
      expect(limitOf(["x".repeat(500)])).toBeUndefined();
      expect(utf8ByteLength(JSON.stringify(changesOfJsonBytes(284)))).toBe(16 * 1024);
      expect(limitOf(changesOfJsonBytes(284))).toBeUndefined();
    });
  });

  describe("when the changes go one past a limit", () => {
    /** @scenario "The changes limits hold at their edges, counting characters and UTF-8 bytes" */
    it("names the limit each breaks", () => {
      expect(limitOf(Array.from({ length: 51 }, (_, line) => `Change ${line}`))).toBe(
        "At most 50 changes",
      );
      expect(limitOf(["x".repeat(501)])).toBe("A change is over 500 characters");
      expect(limitOf(changesOfJsonBytes(285))).toBe("The changes are over 16 KiB");
    });
  });

  describe("when a line is made of emoji", () => {
    /** @scenario "The changes limits hold at their edges, counting characters and UTF-8 bytes" */
    it("counts each emoji as one character", () => {
      expect(limitOf([EMOJI.repeat(500)])).toBeUndefined();
      expect(limitOf([EMOJI.repeat(501)])).toBe("A change is over 500 characters");
    });

    /** @scenario "The changes limits hold at their edges, counting characters and UTF-8 bytes" */
    it("counts each emoji's 4 bytes towards 16 KiB", () => {
      const changes = Array.from({ length: 9 }, () => EMOJI.repeat(500));

      expect(limitOf(changes)).toBe("The changes are over 16 KiB");
    });
  });
});

describe("utf8ByteLength()", () => {
  /** @scenario "The changes limits hold at their edges, counting characters and UTF-8 bytes" */
  it("counts 1 to 4 bytes per character, as UTF-8 encodes it", () => {
    expect(["a", "é", "€", EMOJI].map(utf8ByteLength)).toEqual([1, 2, 3, 4]);
  });
});

describe("checkChangesLimits()", () => {
  /** @scenario "The changes limits hold at their edges, counting characters and UTF-8 bytes" */
  it("names the hook or block and the limit, and passes changes within them", () => {
    const tooMany = Array.from({ length: 51 }, (_, line) => `Change ${line}`);

    expect(checkChangesLimits({ subject: "setup hook", changes: tooMany })).toEqual({
      ok: false,
      problem: "The setup hook's changes break a limit: At most 50 changes.",
    });
    expect(checkChangesLimits({ subject: "call block", changes: ["Refunded"] })).toEqual({
      ok: true,
    });
    expect(checkChangesLimits({ subject: "call block", changes: undefined })).toEqual({
      ok: true,
    });
  });
});
