/**
 * While overseer access is on: an admin looks inside a personal project and changes nothing, and
 * nobody else is let in but its owner, or a direct grant holder where the owner is not clear.
 * @see modules/authz/specs/permission-resolution.feature
 * @vitest-environment node
 */
import { describe, expect, it } from "vitest";

import {
  ANSWERS,
  ASKED,
  authzOverPlaces,
  CLEAR,
  ORG,
  PLACES,
} from "./authz-grants-decide.fixture.ts";

const marksOf = (answers: readonly boolean[]) =>
  answers.map((allowed) => (allowed ? "+" : "-")).join("");

describe.each(["read", "write"] as const)("given a personal project, to %s inside", (act) => {
  const permission = ASKED[act];

  /** @scenario "A grant on a personal workspace itself keeps its reach" */
  it.each(ANSWERS)("answers $who one project at a time", async ({ principal, [act]: expected }) => {
    const authz = authzOverPlaces();
    const byId = [];
    const byHand = [];
    for (const { projectId, teamId } of PLACES) {
      byId.push((await authz.checkByIds({ principal, permission, projectId })).allowed);
      byHand.push(
        await authz.can({
          principal,
          permission,
          scope: { type: "project", id: projectId, teamId, organizationId: ORG },
        }),
      );
    }

    expect({ byId: marksOf(byId), byHand: marksOf(byHand) }).toEqual({
      byId: expected,
      byHand: expected,
    });
  });

  /** @scenario "A grant on a personal workspace itself keeps its reach" */
  it.each(ANSWERS)(
    "answers $who for all of them at once",
    async ({ principal, [act]: expected }) => {
      const { projects } = await authzOverPlaces().canBatchByIds({
        principal,
        permission,
        organizationId: ORG,
        teams: [],
        projects: PLACES,
      });

      expect(marksOf(PLACES.map(({ projectId }) => projects.get(projectId) ?? false))).toBe(
        expected,
      );
    },
  );
});

describe("given a member whose role is organization-wide", () => {
  /** @scenario "An organization-wide role stops at a personal workspace" */
  it("refuses them inside a personal project while overseer access is off", async () => {
    await expect(
      authzOverPlaces("off").checkByIds({
        principal: { type: "user", id: "mia" },
        permission: ASKED.read,
        projectId: CLEAR.projectId,
      }),
    ).resolves.toMatchObject({ allowed: false, denialReason: "personal-project-private" });
  });
});
