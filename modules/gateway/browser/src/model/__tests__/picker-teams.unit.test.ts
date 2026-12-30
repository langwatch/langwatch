import { describe, expect, it } from "vitest";

import { pickerTeamsOf } from "../picker-teams.ts";

const teams = [
  { id: "team_support", isPersonal: false, ownerUserId: null },
  { id: "personal_ana", isPersonal: true, ownerUserId: "ana" },
  { id: "personal_ben", isPersonal: true, ownerUserId: "ben" },
];

describe("pickerTeamsOf", () => {
  describe("given a shared team and personal workspaces for two members", () => {
    /** @scenario A scope picker leaves other members' personal workspaces out */
    it("offers the shared team and the reader's own workspace", () => {
      expect(pickerTeamsOf(teams, "ana").map((team) => team.id)).toEqual([
        "team_support",
        "personal_ana",
      ]);
    });

    /** @scenario A scope picker leaves other members' personal workspaces out */
    it("offers only the shared team while the reader is unknown", () => {
      expect(pickerTeamsOf(teams, undefined).map((team) => team.id)).toEqual(["team_support"]);
    });
  });
});
