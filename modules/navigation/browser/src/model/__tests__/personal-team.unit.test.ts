import { describe, expect, it } from "vitest";

import { isColleaguesPersonalProjectAt, isOwnPersonalTeam } from "../personal-team.ts";

describe("isOwnPersonalTeam", () => {
  describe("when the reader is not known yet", () => {
    it("claims no personal team, even one with no owner", () => {
      expect(isOwnPersonalTeam({ isPersonal: true }, void 0)).toBe(false);
    });
  });
});

describe("isColleaguesPersonalProjectAt", () => {
  const janes = { isPersonal: true, ownerUserId: "user_jane" };
  const at = (pathname: string, userId: string) =>
    isColleaguesPersonalProjectAt({
      team: janes,
      projectSlug: "personal-jane-abc123",
      pathname,
      userId,
    });

  /** @scenario A colleague's personal project shows the colleague's project, not my name */
  it("holds for an admin at the colleague's project address, not for its owner or elsewhere", () => {
    expect(at("/personal-jane-abc123/messages", "user_admin")).toBe(true);
    expect(at("/personal-jane-abc123/messages", "user_jane")).toBe(false);
    expect(at("/coding-agents", "user_admin")).toBe(false);
  });
});
