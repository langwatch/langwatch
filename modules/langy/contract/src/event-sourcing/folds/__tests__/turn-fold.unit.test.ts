import { describe, expect, it } from "vitest";

import {
  LANGY_CONVERSATION_EVENT_TYPES,
  LANGY_CONVERSATION_TURN_STATUS,
  LANGY_TURN_TOOL_CALL_STATUS,
} from "../../../constants.ts";
import {
  foldLangyConversationTurn,
  initLangyConversationTurnState,
  makeConversationTurnKey,
  parseConversationTurnKey,
  type LangyConversationTurnEvent,
  type LangyConversationTurnFoldState,
} from "../turn-fold.ts";

const IDS = { conversationId: "conv-1", turnId: "turn-1" };

function fold(
  events: LangyConversationTurnEvent[],
  from: LangyConversationTurnFoldState = initLangyConversationTurnState(),
): LangyConversationTurnFoldState {
  return events.reduce(foldLangyConversationTurn, from);
}

function accepted(at = 1_000): LangyConversationTurnEvent {
  return {
    type: LANGY_CONVERSATION_EVENT_TYPES.AGENT_TURN_ACCEPTED,
    occurredAt: at,
    data: { ...IDS, questionParts: [{ type: "text", text: "why?" }] },
  };
}

function responded(
  outcome: "completed" | "failed" | "stopped",
  at = 5_000,
): LangyConversationTurnEvent {
  return {
    type: LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONDED,
    occurredAt: at,
    data: {
      ...IDS,
      messageId: "msg-1",
      role: "assistant",
      parts: [{ type: "text", text: "because." }],
      outcome,
      error: outcome === "failed" ? "model refused" : null,
    },
  };
}

describe("foldLangyConversationTurn", () => {
  describe("given a clean accept → respond lifecycle", () => {
    it("folds one self-contained turn document", () => {
      const state = fold([accepted(), responded("completed")]);

      expect(state.ConversationId).toBe("conv-1");
      expect(state.TurnId).toBe("turn-1");
      expect(state.Status).toBe(LANGY_CONVERSATION_TURN_STATUS.COMPLETED);
      expect(state.QuestionParts).toEqual([{ type: "text", text: "why?" }]);
      expect(state.AnswerParts).toEqual([{ type: "text", text: "because." }]);
      expect(state.StartedAt).toBe(1_000);
      expect(state.EndedAt).toBe(5_000);
      expect(state.Error).toBeNull();
    });

    it("never mutates the input state — the fold is pure", () => {
      const before = initLangyConversationTurnState();
      const snapshot = structuredClone(before);
      fold([accepted(), responded("completed")], before);
      expect(before).toEqual(snapshot);
    });
  });

  describe("when the user stops the turn mid-answer (ADR-078)", () => {
    it("keeps the partial answer, reads stopped, and carries no error", () => {
      const state = fold([accepted(), responded("stopped")]);
      expect(state.Status).toBe(LANGY_CONVERSATION_TURN_STATUS.STOPPED);
      expect(state.AnswerParts.length).toBeGreaterThan(0);
      expect(state.Error).toBeNull();
    });
  });

  describe("when the answer-carrying terminal reports failure", () => {
    it("reads failed and keeps the failure text", () => {
      const state = fold([accepted(), responded("failed")]);
      expect(state.Status).toBe(LANGY_CONVERSATION_TURN_STATUS.FAILED);
      expect(state.Error).toBe("model refused");
    });
  });

  describe("when the no-answer stall terminalizes the turn", () => {
    it("reads failed with the stall error and no answer", () => {
      const state = fold([
        accepted(),
        {
          type: LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONSE_FAILED,
          occurredAt: 9_000,
          data: { ...IDS, error: "worker went silent" },
        },
      ]);
      expect(state.Status).toBe(LANGY_CONVERSATION_TURN_STATUS.FAILED);
      expect(state.Error).toBe("worker went silent");
      expect(state.AnswerParts).toEqual([]);
      expect(state.EndedAt).toBe(9_000);
    });
  });

  describe("given tool call lifecycle events", () => {
    it("initiates then resolves in place, keeping initiation order", () => {
      const state = fold([
        accepted(),
        {
          type: LANGY_CONVERSATION_EVENT_TYPES.TOOL_CALL_INITIATED,
          occurredAt: 2_000,
          data: { ...IDS, toolCallId: "t-1", toolName: "bash", command: "ls" },
        },
        {
          type: LANGY_CONVERSATION_EVENT_TYPES.TOOL_CALL_INITIATED,
          occurredAt: 2_100,
          data: { ...IDS, toolCallId: "t-2", toolName: "webfetch" },
        },
        {
          type: LANGY_CONVERSATION_EVENT_TYPES.TOOL_CALL_SUCCEEDED,
          occurredAt: 2_500,
          data: {
            ...IDS,
            toolCallId: "t-1",
            toolName: "bash",
            durationMs: 500,
          },
        },
      ]);

      expect(state.ToolCalls.map((t) => t.toolCallId)).toEqual(["t-1", "t-2"]);
      expect(state.ToolCalls[0]).toMatchObject({
        status: LANGY_TURN_TOOL_CALL_STATUS.SUCCEEDED,
        command: "ls",
        durationMs: 500,
      });
      expect(state.ToolCalls[1]?.status).toBe(LANGY_TURN_TOOL_CALL_STATUS.INITIATED);
    });

    it("lands a terminal whose initiated frame never arrived (defensive upsert)", () => {
      const state = fold([
        {
          type: LANGY_CONVERSATION_EVENT_TYPES.TOOL_CALL_FAILED,
          occurredAt: 3_000,
          data: {
            ...IDS,
            toolCallId: "t-lost",
            toolName: "bash",
            errorText: "exit 1",
          },
        },
      ]);
      expect(state.ToolCalls).toHaveLength(1);
      expect(state.ToolCalls[0]).toMatchObject({
        toolCallId: "t-lost",
        status: LANGY_TURN_TOOL_CALL_STATUS.FAILED,
        errorText: "exit 1",
      });
      // Identity hydrates from ANY turn event — a mid-stream fold still knows
      // which turn it is.
      expect(state.TurnId).toBe("turn-1");
    });
  });

  describe("given repeated plan snapshots", () => {
    it("keeps the whole latest list — last write wins", () => {
      const state = fold([
        accepted(),
        {
          type: LANGY_CONVERSATION_EVENT_TYPES.PLAN_UPDATED,
          occurredAt: 2_000,
          data: { ...IDS, items: [{ content: "a", status: "pending" }] },
        },
        {
          type: LANGY_CONVERSATION_EVENT_TYPES.PLAN_UPDATED,
          occurredAt: 3_000,
          data: {
            ...IDS,
            items: [
              { content: "a", status: "completed" },
              { content: "b", status: "in_progress" },
            ],
          },
        },
      ]);
      expect(state.Plan).toEqual([
        { content: "a", status: "completed" },
        { content: "b", status: "in_progress" },
      ]);
      expect(state.Status).toBe(LANGY_CONVERSATION_TURN_STATUS.RUNNING);
    });
  });

  describe("when the same terminal is folded twice (at-least-once delivery)", () => {
    it("is idempotent — the second application changes nothing", () => {
      const once = fold([accepted(), responded("completed")]);
      const twice = fold([responded("completed")], once);
      expect(twice).toEqual(once);
    });
  });

  describe("given a team turn accepted with its caller's key and source", () => {
    const teamRun = {
      idempotencyKey: "insight-daily-run:schedule-1:run-1",
      source: { kind: "insight_schedule", ref: { scheduleId: "schedule-1" } },
    };
    const teamAccepted: LangyConversationTurnEvent = {
      type: LANGY_CONVERSATION_EVENT_TYPES.AGENT_TURN_ACCEPTED,
      occurredAt: 1_000,
      data: { ...IDS, teamRun },
    };

    /** @scenario "A team turn's settle echoes its caller's key and source" */
    it("keeps the key and source on the turn through either settle", () => {
      const answered = fold([teamAccepted, responded("completed")]);
      const stalled = fold([
        teamAccepted,
        {
          type: LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONSE_FAILED,
          occurredAt: 9_000,
          data: { ...IDS, error: "worker went silent" },
        },
      ]);

      expect(answered.TeamRun).toEqual(teamRun);
      expect(stalled.TeamRun).toEqual(teamRun);
    });

    it("records none for a turn accepted without one", () => {
      expect(fold([accepted(), responded("completed")])).not.toHaveProperty("TeamRun");
    });
  });
});

describe("conversation turn keys", () => {
  it("round-trips (conversationId, turnId) through the composite key", () => {
    const key = makeConversationTurnKey("conv-1", "turn-1");
    expect(parseConversationTurnKey(key)).toEqual({
      conversationId: "conv-1",
      turnId: "turn-1",
    });
  });

  describe("given priced model calls of the turn", () => {
    const priced = (gatewayRequestId: string, costNanoUsd: number): LangyConversationTurnEvent => ({
      type: LANGY_CONVERSATION_EVENT_TYPES.TURN_COST_RECORDED,
      occurredAt: 2_000,
      data: { ...IDS, gatewayRequestId, costNanoUsd, costUsd: costNanoUsd / 1e9 },
    });

    /** @scenario "A turn's calls add up, and a redelivered call counts once" */
    it("sums the calls and counts a redelivered call once", () => {
      const state = fold([
        accepted(),
        priced("req-1", 1_000_000),
        priced("req-2", 2_500_000),
        priced("req-1", 1_000_000),
      ]);

      expect(state.Cost).toEqual({
        costNanoUsd: 3_500_000,
        callCount: 2,
        gatewayRequestIds: ["req-1", "req-2"],
      });
    });

    /** @scenario "A turn's calls add up, and a redelivered call counts once" */
    it("leaves the turn's status and answer alone", () => {
      const ended = fold([accepted(), responded("completed")]);
      const state = fold([priced("req-1", 1_000_000)], ended);

      expect(state.Status).toBe(LANGY_CONVERSATION_TURN_STATUS.COMPLETED);
      expect(state.AnswerParts).toEqual(ended.AnswerParts);
    });
  });

  describe("given a member's post queued on the server", () => {
    const queued: LangyConversationTurnEvent = {
      type: LANGY_CONVERSATION_EVENT_TYPES.MEMBER_MESSAGE_QUEUED,
      occurredAt: 500,
      data: {
        ...IDS,
        userId: "user-member",
        messageId: "msg-q",
        questionParts: [{ type: "text", text: "fix it" }],
      },
    };
    const dropped = (at = 900): LangyConversationTurnEvent => ({
      type: LANGY_CONVERSATION_EVENT_TYPES.QUEUED_MESSAGE_DROPPED,
      occurredAt: at,
      data: { ...IDS, userId: "user-member", reason: "author_left" },
    });

    /** @scenario "A queued post folds to a queued turn, and a dropped one to dropped" */
    it("folds to a queued turn that holds the posted question", () => {
      const state = fold([queued]);

      expect(state.Status).toBe(LANGY_CONVERSATION_TURN_STATUS.QUEUED);
      expect(state.QuestionParts).toEqual([{ type: "text", text: "fix it" }]);
      expect(state.StartedAt).toBeNull();
    });

    /** @scenario "A queued post folds to a queued turn, and a dropped one to dropped" */
    it("folds a drop to dropped, ended when it was dropped", () => {
      const state = fold([queued, dropped()]);

      expect(state.Status).toBe(LANGY_CONVERSATION_TURN_STATUS.DROPPED);
      expect(state.EndedAt).toBe(900);
    });

    /** @scenario "A queued post folds to a queued turn, and a dropped one to dropped" */
    it("folds a later start to running", () => {
      const state = fold([queued, accepted(1_000)]);

      expect(state.Status).toBe(LANGY_CONVERSATION_TURN_STATUS.RUNNING);
      expect(state.StartedAt).toBe(1_000);
    });

    it("never undoes a start with a late drop", () => {
      const state = fold([queued, accepted(1_000), dropped(1_100)]);

      expect(state.Status).toBe(LANGY_CONVERSATION_TURN_STATUS.RUNNING);
      expect(state.EndedAt).toBeNull();
    });
  });

  describe("given the turn statuses a reader validates against", () => {
    /** @scenario "A reader accepts the queued and dropped statuses" */
    it("holds queued and dropped", () => {
      expect(Object.values(LANGY_CONVERSATION_TURN_STATUS)).toEqual(
        expect.arrayContaining(["queued", "dropped"]),
      );
    });
  });
});
