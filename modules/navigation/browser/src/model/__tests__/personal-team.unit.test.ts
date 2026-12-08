import { describe, expect, it } from "vitest";

import { isOwnPersonalTeam } from "../personal-team.ts";

describe("isOwnPersonalTeam", () => {
  describe("when the reader is not known yet", () => {
    it("claims no personal team, even one with no owner", () => {
      expect(isOwnPersonalTeam({ isPersonal: true }, void 0)).toBe(false);
    });
  });
});
