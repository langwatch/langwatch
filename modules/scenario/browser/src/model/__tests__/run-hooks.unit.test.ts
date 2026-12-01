/**
 * @see modules/scenario/specs/scenario-run-hooks.feature
 */
import { ScenarioRunStatus } from "@langwatch/scenario-contract";
import type { DisplayPart } from "@langwatch/trace-contract/conversation";
import { describe, expect, it } from "vitest";

import { placeCallChanges, runHooksViewOf } from "../run-hooks.ts";

describe("runHooksViewOf()", () => {
  describe("given a finished run that recorded no hooks and has no known target type", () => {
    /** @scenario 'A run with no known target type offers no "Rerun and keep data" and is not marked "No hooks"' */
    it("is not marked No hooks", () => {
      const view = runHooksViewOf({
        metadata: { langwatch: { targetReferenceId: "agent_1" } },
        status: ScenarioRunStatus.SUCCESS,
      });

      expect(view.noHooks).toBe(false);
    });
  });

  describe("given a setup that returned a state and no changes", () => {
    /** @scenario "A setup that returns no changes shows its state and a hint to return changes" */
    it("asks for changes", () => {
      const view = runHooksViewOf({
        metadata: {
          langwatch: {
            targetReferenceId: "agent_shop",
            targetType: "connected",
            hooks: { setup: { status: "ok", durationMs: 1, state: { accountId: "acct_42" } } },
          },
        },
        status: ScenarioRunStatus.SUCCESS,
      });

      expect(view.asksForChanges).toBe(true);
    });
  });

  describe("given a setup that returned changes, even an empty list", () => {
    /** @scenario "The run shows what setup changed, with the handoff state collapsed" */
    it("does not ask for changes", () => {
      for (const changes of [["Created account acct_42"], []]) {
        const view = runHooksViewOf({
          metadata: {
            langwatch: {
              targetReferenceId: "agent_shop",
              targetType: "connected",
              hooks: {
                setup: { status: "ok", durationMs: 1, state: { accountId: "acct_42" }, changes },
              },
            },
          },
          status: ScenarioRunStatus.SUCCESS,
        });

        expect(view.asksForChanges).toBe(false);
      }
    });
  });

  describe("given a run whose call block reported changes on a turn", () => {
    /** @scenario "A call block's changes show under their turn" */
    it("reads them off the run", () => {
      const calls = [{ turn: 1, changes: ["Refunded order ord_7"] }];
      const view = runHooksViewOf({
        metadata: {
          langwatch: { targetReferenceId: "agent_shop", targetType: "connector", hooks: { calls } },
        },
        status: ScenarioRunStatus.SUCCESS,
      });

      expect(view.calls).toEqual(calls);
    });
  });
});

describe("placeCallChanges()", () => {
  const text = (id: string, role: string): DisplayPart => ({
    kind: "text",
    id,
    role,
    content: id,
    traceId: "trace_1",
  });

  describe("given two turns that share one trace", () => {
    /** @scenario "A call block's changes show under their turn" */
    it("places each turn's changes under that turn's last reply part, by its position", () => {
      const placed = placeCallChanges({
        parts: [
          text("ask", "user"),
          text("reply-1a", "assistant"),
          { kind: "tool", id: "lookup", name: "lookup", arguments: {}, traceId: "trace_1" },
          text("reply-1b", "assistant"),
          text("answer", "user"),
          text("reply-2", "assistant"),
        ],
        calls: [
          { turn: 0, changes: ["Looked up order ord_3"] },
          { turn: 1, changes: ["Refunded order ord_3"] },
        ],
      });

      expect([...placed.underPart]).toEqual([
        ["reply-1b", ["Looked up order ord_3"]],
        ["reply-2", ["Refunded order ord_3"]],
      ]);
      expect(placed.unplaced).toEqual([]);
    });
  });

  describe("given an agent that speaks first", () => {
    /** @scenario "A call block's changes show under their turn" */
    it("counts its greeting as the first turn", () => {
      const placed = placeCallChanges({
        parts: [text("greeting", "assistant"), text("ask", "user"), text("reply", "assistant")],
        calls: [{ turn: 1, changes: ["Opened a ticket"] }],
      });

      expect(placed.underPart.get("reply")).toEqual(["Opened a ticket"]);
    });
  });

  describe("given a turn with no reply to sit under", () => {
    /** @scenario "A call block's changes show under their turn" */
    it("keeps it to show after the conversation", () => {
      const placed = placeCallChanges({
        parts: [text("ask", "user"), text("reply", "assistant")],
        calls: [{ turn: 3, changes: ["Sent the receipt"] }],
      });

      expect(placed.underPart.size).toBe(0);
      expect(placed.unplaced).toEqual([{ turn: 3, changes: ["Sent the receipt"] }]);
    });
  });
});
