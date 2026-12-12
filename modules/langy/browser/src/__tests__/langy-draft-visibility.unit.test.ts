import { beforeEach, describe, expect, it } from "vitest";

import { selectDraftVisibility, useLangyStore } from "../behavior/langy.store.ts";

/**
 * A new conversation is team by default where team is on offer, and private everywhere else.
 * Decision: dev/docs/adr/232-team-langy.md (decision 1).
 * Spec: specs/langy/team-conversation.feature
 */

const langy = () => useLangyStore.getState();
const draftVisibility = ({ canTeam }: { canTeam: boolean }) =>
  selectDraftVisibility(langy(), { canTeam });

describe("the next new conversation's visibility", () => {
  beforeEach(() => {
    langy().resetForProject("project-test");
    langy().startNewConversation();
  });

  describe("given team conversations are on offer", () => {
    it("is team until the person picks", () => {
      expect(draftVisibility({ canTeam: true })).toBe("team");
    });

    it("is private once the person picks private", () => {
      langy().setDraftVisibility("private");

      expect(draftVisibility({ canTeam: true })).toBe("private");
    });

    it("goes back to team on the next new chat", () => {
      langy().setDraftVisibility("private");

      langy().startNewConversation();

      expect(draftVisibility({ canTeam: true })).toBe("team");
    });

    it("goes back to team when the panel moves to another project", () => {
      langy().setDraftVisibility("private");

      langy().resetForProject("project-other");

      expect(draftVisibility({ canTeam: true })).toBe("team");
    });
  });

  describe("given team conversations are not on offer", () => {
    it("is private", () => {
      expect(draftVisibility({ canTeam: false })).toBe("private");
    });

    it("stays private even after a team pick left over from elsewhere", () => {
      langy().setDraftVisibility("team");

      expect(draftVisibility({ canTeam: false })).toBe("private");
    });
  });
});
