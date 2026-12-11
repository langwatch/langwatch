import { AggregateProjectIsReadOnlyError } from "@langwatch/project-contract";
import { describe, expect, it } from "vitest";

import {
  deriveLangyConversationScope,
  langyConversationOwnershipOf,
  langyConversationScopeTypeOf,
} from "../langy-conversation-scope.rules.ts";

const LLM_OPS = { kind: "application", isPersonal: false };
const GOVERNANCE = { kind: "internal_governance", isPersonal: false };
const PERSONAL = { kind: "application", isPersonal: true };
const AGGREGATE = { kind: "aggregate", isPersonal: false };

describe("langyConversationScopeTypeOf", () => {
  /** @scenario "A new conversation records the kind of project it belongs to" */
  it("names an LLM Ops, a governance and a personal project by their kind", () => {
    expect(langyConversationScopeTypeOf(LLM_OPS)).toBe("llm_ops_project");
    expect(langyConversationScopeTypeOf(GOVERNANCE)).toBe("governance_project");
    expect(langyConversationScopeTypeOf(PERSONAL)).toBe("personal_project");
  });

  /** @scenario "An aggregate project has no team Langy" */
  it("refuses an aggregate project as read-only", () => {
    expect(() => langyConversationScopeTypeOf(AGGREGATE)).toThrow(AggregateProjectIsReadOnlyError);
  });
});

describe("deriveLangyConversationScope", () => {
  describe("when team Langy is not released", () => {
    /** @scenario "While team Langy is off, a new conversation is private and records nothing new" */
    it("records nothing, even for a team member asking for a team conversation", () => {
      expect(
        deriveLangyConversationScope({
          project: LLM_OPS,
          requested: "team",
          teamReleased: false,
          isTeamMember: true,
        }),
      ).toBeUndefined();
    });
  });

  describe("when team Langy is released", () => {
    /** @scenario "A team member's new team conversation is recorded as team" */
    it("records a team member's team conversation as team, under the project's kind", () => {
      expect(
        deriveLangyConversationScope({
          project: LLM_OPS,
          requested: "team",
          teamReleased: true,
          isTeamMember: true,
        }),
      ).toEqual({ scopeType: "llm_ops_project", visibility: "team" });
    });

    /** @scenario "A person who is not on the team asking for a team conversation gets a private one" */
    it("records a team conversation asked for by someone off the team as private", () => {
      expect(
        deriveLangyConversationScope({
          project: LLM_OPS,
          requested: "team",
          teamReleased: true,
          isTeamMember: false,
        }),
      ).toEqual({ scopeType: "llm_ops_project", visibility: "private" });
    });

    /** @scenario "A personal project's conversation is private even when team is asked for" */
    it("records a personal project's conversation as private", () => {
      expect(
        deriveLangyConversationScope({
          project: PERSONAL,
          requested: "team",
          teamReleased: true,
          isTeamMember: true,
        }),
      ).toEqual({ scopeType: "personal_project", visibility: "private" });
    });

    it("records a conversation nobody asked to be team as private", () => {
      expect(
        deriveLangyConversationScope({
          project: LLM_OPS,
          requested: undefined,
          teamReleased: true,
          isTeamMember: true,
        }),
      ).toEqual({ scopeType: "llm_ops_project", visibility: "private" });
    });

    /** @scenario "An aggregate project has no team Langy" */
    it("refuses a team conversation in an aggregate project as read-only", () => {
      expect(() =>
        deriveLangyConversationScope({
          project: AGGREGATE,
          requested: "team",
          teamReleased: true,
          isTeamMember: true,
        }),
      ).toThrow(AggregateProjectIsReadOnlyError);
    });
  });
});

describe("langyConversationOwnershipOf", () => {
  const row = (over: { ownerUserId?: string; archived?: boolean; visibility?: string | null }) => ({
    ownerUserId: "user-1",
    archived: false,
    visibility: "private",
    ...over,
  });

  it("tells the reader's own conversation from another person's, team or private", () => {
    expect(langyConversationOwnershipOf({ row: row({}), userId: "user-1" })).toBe("owned");
    expect(langyConversationOwnershipOf({ row: row({}), userId: "user-2" })).toBe("other");
    const team = row({ visibility: "team" });
    expect(langyConversationOwnershipOf({ row: team, userId: "user-1" })).toBe("owned_team");
    expect(langyConversationOwnershipOf({ row: team, userId: "user-2" })).toBe("other_team");
  });

  it("reads a missing visibility as private", () => {
    expect(langyConversationOwnershipOf({ row: row({ visibility: null }), userId: "user-2" })).toBe(
      "other",
    );
  });

  it("answers archived before who held it, and missing for no row", () => {
    const archivedTeam = row({ archived: true, visibility: "team" });
    expect(langyConversationOwnershipOf({ row: archivedTeam, userId: "user-1" })).toBe("archived");
    expect(langyConversationOwnershipOf({ row: null, userId: "user-1" })).toBe("missing");
  });
});
