import { describe, expect, it } from "vitest";

import {
  LANGY_CONVERSATION_EVENT_TYPES,
  LANGY_CONVERSATION_STATUS,
  type LangyConversationScopeType,
  type LangyConversationVisibility,
} from "../../../constants.ts";
import {
  foldLangyConversationState,
  initLangyConversationState,
  type LangyConversationStateEvent,
  type LangyConversationStateFoldState,
} from "../conversation-fold.ts";

const CONVERSATION_ID = "conv-1";

function fold(events: LangyConversationStateEvent[]): LangyConversationStateFoldState {
  return events.reduce(foldLangyConversationState, initLangyConversationState());
}

function accepted({
  turnId,
  model,
  at = 1_000,
}: {
  turnId: string;
  model?: string;
  at?: number;
}): LangyConversationStateEvent {
  return {
    type: LANGY_CONVERSATION_EVENT_TYPES.AGENT_TURN_ACCEPTED,
    occurredAt: at,
    data: {
      conversationId: CONVERSATION_ID,
      turnId,
      ...(model ? { model } : {}),
    },
  };
}

function responded({
  turnId,
  at = 2_000,
}: {
  turnId: string;
  at?: number;
}): LangyConversationStateEvent {
  return {
    type: LANGY_CONVERSATION_EVENT_TYPES.AGENT_RESPONDED,
    occurredAt: at,
    data: {
      conversationId: CONVERSATION_ID,
      turnId,
      messageId: `msg-${turnId}`,
      role: "assistant",
      parts: [],
      outcome: "completed",
    },
  };
}

function recorded({
  role,
  text,
  at = 3_000,
}: {
  role: "user" | "system";
  text: string;
  at?: number;
}): LangyConversationStateEvent {
  return {
    type: LANGY_CONVERSATION_EVENT_TYPES.MESSAGE_RECORDED,
    occurredAt: at,
    data: {
      conversationId: CONVERSATION_ID,
      userId: "user-1",
      messageId: `msg-${at}`,
      role,
      parts: [{ type: "text", text }],
    },
  };
}

function started({
  origin,
  scopeType,
  visibility,
}: {
  origin?: "interactive" | "run";
  scopeType?: LangyConversationScopeType;
  visibility?: LangyConversationVisibility;
} = {}): LangyConversationStateEvent {
  return {
    type: LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_STARTED,
    occurredAt: 500,
    data: {
      conversationId: CONVERSATION_ID,
      userId: "user-1",
      title: null,
      ...(origin ? { origin } : {}),
      ...(scopeType ? { scopeType } : {}),
      ...(visibility ? { visibility } : {}),
    },
  };
}

function forked({ origin }: { origin?: "interactive" | "run" } = {}): LangyConversationStateEvent {
  return {
    type: LANGY_CONVERSATION_EVENT_TYPES.CONVERSATION_FORKED,
    occurredAt: 500,
    data: {
      conversationId: CONVERSATION_ID,
      sourceConversationId: "conv-source",
      userId: "user-1",
      title: "Daily insights - Costs (fork)",
      runToken: "run-token",
      ...(origin ? { origin } : {}),
    },
  };
}

describe("foldLangyConversationState", () => {
  describe("when a conversation is forked", () => {
    /** @scenario "A fork of a run conversation is a run conversation" */
    it("keeps the origin run for a fork of a run, and reads any other fork as interactive", () => {
      expect(fold([forked({ origin: "run" })]).Origin).toBe("run");
      expect(fold([forked()]).Origin).toBe("interactive");
    });

    it("makes the copy private to the person who forked it", () => {
      const state = fold([forked()]);

      expect(state.Visibility).toBe("private");
      expect(state.ScopeType).toBeNull();
    });
  });

  describe("when a conversation is started", () => {
    /** @scenario "A conversation started before origins existed is interactive" */
    it("reads an event stored without an origin as interactive", () => {
      expect(fold([started()]).Origin).toBe("interactive");
    });

    it("keeps the origin a run conversation was started with", () => {
      const state = fold([started({ origin: "run" }), accepted({ turnId: "t1" })]);

      expect(state.Origin).toBe("run");
    });

    describe("when the start recorded no scope and no visibility", () => {
      /** @scenario "A conversation started before team Langy is private" */
      it("reads as private, with no scope of its own so its project decides it", () => {
        const state = fold([started(), accepted({ turnId: "t1" })]);

        expect(state.Visibility).toBe("private");
        expect(state.ScopeType).toBeNull();
      });
    });

    describe("when the start recorded a scope and a visibility", () => {
      /** @scenario "A team member's new team conversation is recorded as team" */
      it("keeps both through the turns that follow", () => {
        const state = fold([
          started({ scopeType: "llm_ops_project", visibility: "team" }),
          accepted({ turnId: "t1" }),
          responded({ turnId: "t1" }),
        ]);

        expect(state.ScopeType).toBe("llm_ops_project");
        expect(state.Visibility).toBe("team");
      });
    });
  });

  describe("when a turn is accepted carrying its model", () => {
    /** @scenario Reopening a conversation restores the model it last ran on */
    it("remembers the model as the conversation's last model", () => {
      const state = fold([accepted({ turnId: "t1", model: "openai/gpt-5-mini" })]);

      expect(state.LastModel).toBe("openai/gpt-5-mini");
    });

    it("keeps the newest model when turns switch models", () => {
      const state = fold([
        accepted({ turnId: "t1", model: "openai/gpt-5-mini", at: 1_000 }),
        accepted({ turnId: "t2", model: "custom/stealth/ox-alpha", at: 2_000 }),
      ]);

      expect(state.LastModel).toBe("custom/stealth/ox-alpha");
    });
  });

  describe("when an accepted turn carries no model", () => {
    it("keeps the model an earlier turn recorded", () => {
      const state = fold([
        accepted({ turnId: "t1", model: "openai/gpt-5-mini", at: 1_000 }),
        accepted({ turnId: "t2", at: 2_000 }),
      ]);

      expect(state.LastModel).toBe("openai/gpt-5-mini");
    });

    it("stays null for a conversation that never recorded one", () => {
      const state = fold([accepted({ turnId: "t1" })]);

      expect(state.LastModel).toBeNull();
    });
  });

  describe("when a message is recorded", () => {
    describe("when it comes from the developer", () => {
      it("opens the conversation for the turn that answers it", () => {
        const state = fold([
          accepted({ turnId: "t1" }),
          responded({ turnId: "t1", at: 2_000 }),
          recorded({ role: "user", text: "Add a health endpoint", at: 3_000 }),
        ]);

        expect(state.Status).toBe(LANGY_CONVERSATION_STATUS.ACTIVE);
      });
    });

    describe("when it is a notice rather than something the developer sent", () => {
      /** @scenario "The disconnect notice does not put the conversation back to work" */
      it("leaves a settled conversation idle", () => {
        const state = fold([
          accepted({ turnId: "t1" }),
          responded({ turnId: "t1", at: 2_000 }),
          recorded({
            role: "system",
            text: "Local folder disconnected: acme-app on rogerio-mbp",
            at: 3_000,
          }),
        ]);

        expect(state.Status).toBe(LANGY_CONVERSATION_STATUS.IDLE);
      });

      it("leaves a running turn running", () => {
        const state = fold([
          accepted({ turnId: "t1" }),
          recorded({
            role: "system",
            text: "Local folder disconnected: acme-app on rogerio-mbp",
            at: 2_000,
          }),
        ]);

        expect(state.Status).toBe(LANGY_CONVERSATION_STATUS.RUNNING);
        expect(state.CurrentTurnId).toBe("t1");
      });

      it("still counts as a message on the conversation", () => {
        const state = fold([
          recorded({
            role: "system",
            text: "Local folder disconnected: acme-app on rogerio-mbp",
          }),
        ]);

        expect(state.MessageCount).toBe(1);
      });
    });
  });
});
