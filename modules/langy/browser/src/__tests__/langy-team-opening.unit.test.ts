import { beforeEach, describe, expect, it } from "vitest";

import { useLangyStore } from "../behavior/langy.store.ts";

/**
 * The opening rule gets one say per arrival in a scope, and never over a choice already made.
 * Decision: dev/docs/adr/232-team-langy.md (decision 10).
 * Spec: specs/langy/team-conversation.feature
 */

const langy = () => useLangyStore.getState();

describe("the panel's opening choice", () => {
  beforeEach(() => {
    langy().resetForProject("project-a");
    langy().resetForProject("project-b");
  });

  describe("given the panel just arrived in a project", () => {
    it("is awaiting a choice", () => {
      expect(langy().awaitingOpeningChoice).toBe(true);
    });

    it("opens the conversation the rule picks, with its history", () => {
      langy().resolveOpening("conv-team");

      expect(langy().activeConversationId).toBe("conv-team");
      expect(langy().historyLoadConversationId).toBe("conv-team");
      expect(langy().awaitingOpeningChoice).toBe(false);
    });

    it("stays on the new chat when the rule picks nothing", () => {
      langy().resolveOpening(null);

      expect(langy().activeConversationId).toBeNull();
      expect(langy().awaitingOpeningChoice).toBe(false);
    });
  });

  describe("given the person already chose", () => {
    it("keeps the conversation they picked", () => {
      langy().selectConversation("conv-picked");

      langy().resolveOpening("conv-team");

      expect(langy().activeConversationId).toBe("conv-picked");
    });

    it("keeps the new chat they started", () => {
      langy().startNewConversation();

      langy().resolveOpening("conv-team");

      expect(langy().activeConversationId).toBeNull();
    });

    it("keeps the question they asked from a page", () => {
      langy().askLangy("Why did this trace fail?", "trace-page");

      langy().resolveOpening("conv-team");

      expect(langy().activeConversationId).toBeNull();
      expect(langy().pendingPrompt).toBe("Why did this trace fail?");
    });
  });
});
