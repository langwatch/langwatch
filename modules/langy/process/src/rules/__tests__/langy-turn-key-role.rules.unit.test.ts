import { describe, expect, it } from "vitest";

import { langyTurnKeyRoleOf } from "../langy-turn-key-role.rules.ts";

describe("langyTurnKeyRoleOf", () => {
  it("runs a private turn on the person's key and a team turn on the team key", () => {
    expect(langyTurnKeyRoleOf({ readOnly: false, visibility: "private" })).toBe("person");
    expect(langyTurnKeyRoleOf({ readOnly: false, visibility: "team" })).toBe("team");
  });

  /** @scenario "A read-only team turn keeps the read-only key" */
  it("keeps the read-only key for a read-only turn, team or private", () => {
    expect(langyTurnKeyRoleOf({ readOnly: true, visibility: "team" })).toBe("read_only");
    expect(langyTurnKeyRoleOf({ readOnly: true, visibility: "private" })).toBe("read_only");
  });
});
