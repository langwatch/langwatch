/**
 * The stored-error ops function end to end through the module: request, passkey approval, redeem,
 * call. The owning modules are stand-ins; what they count is proven in each of them.
 * @see modules/staff-access/specs/staff-access-functions-stored-errors.feature
 */
import type { StoredErrorLeftoversPage } from "@langwatch/evaluation-contract/stored-error-leftovers";
import { describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import { ACME, codeOf, redeemedSession, staffAccessWorld } from "./support/staff-access-world.ts";

const NAME = "platform.stored_error_leftovers";
const ACME_PROJECT = `${ACME.id}_project`;
const COUNTS = {
  projectId: ACME_PROJECT,
  isReachable: true,
  keyLikeRows: 6,
  rewritable: 1,
  pastRetention: 3,
  weekEdge: 1,
  tiedVersion: 1,
  deletable: 3,
  oldestWeek: 202620,
  isComplete: true,
};
const pageOf = (nextProjectId: string | null): StoredErrorLeftoversPage => ({
  projects: [{ ...COUNTS, keptByWeek: [{ week: 202620, reason: "past_retention", rows: 3 }] }],
  nextProjectId,
});

async function caller() {
  const world = staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });
  const session = await redeemedSession({ world, scopes: ["ops:read"], functions: [NAME] });
  const call = async (input: unknown) =>
    (await world.app.callFunction({ session, name: NAME, input })).output;
  return { call, storedErrors: world.state.storedErrors };
}

describe("platform.stored_error_leftovers", () => {
  /** @scenario "platform.stored_error_leftovers asks the module that owns the kind" */
  it.each(["evaluation", "experiment", "scenario"] as const)(
    "answers the counts %s holds, and asks no other module",
    async (kind) => {
      const { call, storedErrors } = await caller();
      storedErrors.pages.set(kind, pageOf(null));

      expect(await call({ kind })).toEqual({
        items: [COUNTS],
        total: 1,
        truncated: false,
        nextCursor: null,
      });
      expect(storedErrors.asks).toEqual([{ kind, limit: 10 }]);
    },
  );

  /** @scenario "platform.stored_error_leftovers reads on from its cursor, within one kind" */
  it("asks for the projects after the last one looked at, and refuses another kind's cursor", async () => {
    const { call, storedErrors } = await caller();
    storedErrors.pages.set("scenario", pageOf("project_looked_at_last"));

    const first = (await call({ kind: "scenario", limit: 1 })) as { nextCursor: string };
    expect(first).toMatchObject({ truncated: true, nextCursor: expect.any(String) });
    const { nextCursor: cursor } = first;
    await call({ kind: "scenario", limit: 1, cursor });

    expect(storedErrors.asks.at(-1)).toEqual({
      kind: "scenario",
      limit: 1,
      afterProjectId: "project_looked_at_last",
    });
    expect(await codeOf(call({ kind: "evaluation", cursor }))).toBe("staff_function_bad_cursor");
  });

  /** @scenario "platform.stored_error_leftovers counts one project when it is named" */
  it("asks about the named project alone", async () => {
    const { call, storedErrors } = await caller();

    await call({ kind: "evaluation", projectId: ACME_PROJECT });

    expect(storedErrors.asks).toEqual([{ kind: "evaluation", limit: 10, projectId: ACME_PROJECT }]);
  });
});
