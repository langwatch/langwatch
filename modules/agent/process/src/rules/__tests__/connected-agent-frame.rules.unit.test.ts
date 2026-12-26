/**
 * How the gateway reads one socket message: a frame, a result it cannot read
 * (naming the call and the field), or nothing to act on.
 * @see specs/agents/connected-agents.feature
 * @see modules/agent/specs/scenario-hooks-protocol.feature
 */
import { describe, expect, it } from "vitest";

import { checkResultShape, readSdkFrame } from "../connected-agent-frame.rules.ts";

const resultFrame = (fields: Record<string, unknown>) =>
  JSON.stringify({ protocol: 1, type: "result", callId: "call_1", ...fields });

describe("readSdkFrame()", () => {
  describe("when a result's output is a dict of fields with no role", () => {
    /** @scenario "A result frame the platform cannot read names the field it failed on" */
    it("is an unreadable result for that call, naming output.role", () => {
      const read = readSdkFrame(
        resultFrame({
          output: { output: "Order 42 ships today", thread_id: "t1", order_number: null },
        }),
      );

      expect(read).toMatchObject({ kind: "unreadable_result", callId: "call_1" });
      expect(read.kind === "unreadable_result" && read.issue).toMatch(/^output\.role: /);
    });

    it("names the item when the output is a list of plain strings", () => {
      const read = readSdkFrame(resultFrame({ output: ["hello"] }));

      expect(read).toMatchObject({
        kind: "unreadable_result",
        callId: "call_1",
        issue: expect.stringMatching(/^output\.0: /),
      });
    });
  });

  describe("when a result carries both an output and an error", () => {
    it("is an unreadable result with the refinement's message", () => {
      const read = readSdkFrame(resultFrame({ output: "ok", error: { code: "x", message: "y" } }));

      expect(read).toEqual({
        kind: "unreadable_result",
        callId: "call_1",
        issue: "A result carries an output or an error, and never both",
      });
    });
  });

  describe("when the frame names no call, or is not a result", () => {
    it("is dropped", () => {
      expect(readSdkFrame(resultFrame({ callId: "", output: {} }))).toEqual({ kind: "dropped" });
      expect(readSdkFrame(JSON.stringify({ protocol: 1, type: "ack", callId: 7 }))).toEqual({
        kind: "dropped",
      });
      expect(readSdkFrame("not json")).toEqual({ kind: "dropped" });
    });
  });

  describe("when the frame is well formed", () => {
    it("is the parsed frame", () => {
      expect(
        readSdkFrame(resultFrame({ output: { role: "assistant", content: "hi" } })),
      ).toMatchObject({ kind: "frame", frame: { type: "result", callId: "call_1" } });
      expect(
        readSdkFrame(JSON.stringify({ protocol: 1, type: "ack", callId: "call_1" })),
      ).toMatchObject({ kind: "frame", frame: { type: "ack" } });
    });
  });
});

describe("checkResultShape()", () => {
  const error = { code: "boom", message: "it broke" };

  describe("when a result carries neither an output nor an error", () => {
    /** @scenario "The platform checks a result against the kind of call it answers" */
    it("refuses it for a turn and a setup, and accepts it for a teardown", () => {
      expect(checkResultShape({ kind: "turn", frame: {} })).toEqual({
        complete: false,
        issue: expect.stringMatching(/output or an error/),
      });
      expect(checkResultShape({ kind: "setup", frame: {} })).toEqual({
        complete: false,
        issue: expect.stringMatching(/state or an error/),
      });
      expect(checkResultShape({ kind: "teardown", frame: {} })).toEqual({ complete: true });
    });
  });

  describe("when a result carries what its kind needs", () => {
    /** @scenario "The platform checks a result against the kind of call it answers" */
    it("accepts an output for a turn, a state for a setup, and an error for any kind", () => {
      const complete = { complete: true };
      expect(checkResultShape({ kind: "turn", frame: { output: "hi" } })).toEqual(complete);
      expect(checkResultShape({ kind: "setup", frame: { state: { id: "c_1" } } })).toEqual(
        complete,
      );
      for (const kind of ["turn", "setup", "teardown"] as const) {
        expect(checkResultShape({ kind, frame: { error } })).toEqual(complete);
      }
    });
  });
});

describe("a hook's changes (ADR-237)", () => {
  describe("when a setup result carries changes and no state", () => {
    /** @scenario "The platform accepts a setup result with changes and no state" */
    it("is accepted", () => {
      expect(
        checkResultShape({ kind: "setup", frame: { changes: ["Seeded the catalogue"] } }),
      ).toEqual({ complete: true });
    });
  });

  describe("when a result's changes break a limit", () => {
    /** @scenario "Changes over their limits reach the run with the state beside them" */
    it.each([
      ["over 50 lines", Array.from({ length: 51 }, (_, line) => `Change ${line}`)],
      ["a line over 500 characters", ["x".repeat(501)]],
      ["over 16 KiB in all", Array.from({ length: 40 }, () => "x".repeat(450))],
    ])("reads the frame and its state when %s", (_, changes) => {
      const read = readSdkFrame(resultFrame({ state: { accountId: "acct_42" }, changes }));

      expect(read).toMatchObject({
        kind: "frame",
        frame: { state: { accountId: "acct_42" }, changes },
      });
    });

    /** @scenario "Changes over their limits reach the run with the state beside them" */
    it("is an unreadable result when the changes are not a list of strings", () => {
      expect(readSdkFrame(resultFrame({ state: {}, changes: [42] }))).toMatchObject({
        kind: "unreadable_result",
        callId: "call_1",
        issue: expect.stringContaining("changes"),
      });
    });

    it("reads changes within their limits", () => {
      expect(readSdkFrame(resultFrame({ changes: ["Seeded the catalogue"] }))).toMatchObject({
        kind: "frame",
        frame: { changes: ["Seeded the catalogue"] },
      });
    });
  });
});
