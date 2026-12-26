/**
 * Which Organization boards read the project in view (ADR-003, R12).
 * @see modules/dashboard/specs/dashboards-organization-area.feature
 */

import { describe, expect, it } from "vitest";

import { followsProjectInView } from "../analytics-board-project.ts";

const UNNAMED = null;
const SHARED = {};
const MINE = { isOwnPersonal: true } as const;
const THEIRS = { isOthersPersonal: true } as const;

describe("followsProjectInView", () => {
  it.each([
    { homeProduct: "llm-ops", storedIn: "a shared project", project: SHARED, follows: true },
    { homeProduct: "llm-ops", storedIn: "my personal project", project: MINE, follows: false },
    { homeProduct: "llm-ops", storedIn: "a colleague's", project: THEIRS, follows: true },
    { homeProduct: "llm-ops", storedIn: "an unnamed project", project: UNNAMED, follows: true },
    { homeProduct: "me", storedIn: "a shared project", project: SHARED, follows: false },
    { homeProduct: "me", storedIn: "my personal project", project: MINE, follows: false },
    { homeProduct: "me", storedIn: "a colleague's", project: THEIRS, follows: true },
    { homeProduct: "me", storedIn: "an unnamed project", project: UNNAMED, follows: true },
    { homeProduct: "gateway", storedIn: "an unnamed project", project: UNNAMED, follows: false },
    { homeProduct: "governance", storedIn: "a colleague's", project: THEIRS, follows: false },
    { homeProduct: null, storedIn: "a shared project", project: SHARED, follows: false },
    { homeProduct: null, storedIn: "an unnamed project", project: UNNAMED, follows: false },
  ])(
    "answers $follows for a shared $homeProduct board in $storedIn",
    ({ homeProduct, project, follows }) => {
      expect(followsProjectInView({ homeProduct, scope: "ORGANIZATION", project })).toBe(follows);
    },
  );

  it.each(["PRIVATE", "PROJECT"])("answers false for a %s board", (scope) => {
    expect(followsProjectInView({ homeProduct: "llm-ops", scope, project: SHARED })).toBe(false);
  });
});
