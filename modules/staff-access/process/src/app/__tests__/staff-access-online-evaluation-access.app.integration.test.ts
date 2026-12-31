/**
 * org.online_evaluations: the editor flag per project, organization isolation, paging and the
 * signed approval, on the memory repositories and on Postgres when it is configured.
 * @see modules/staff-access/specs/staff-access-functions-online-evaluations.feature
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import type { StaffAccessRepositories } from "../../repositories/staff-access.repositories.ts";
import {
  ACME_PROJECT,
  closePostgres,
  EDITOR_FLAG,
  GLOBEX_PROJECT,
  hasPostgres,
  itemsOf,
  judge,
  monitor,
  NAME,
  postgresRepositories,
  removeTestRows,
  SECRETS,
  worldWith,
} from "./support/online-evaluation-fixtures.ts";
import {
  ACME,
  codeOf,
  redeemedSession,
  requestBody,
  staffAccessWorld,
} from "./support/staff-access-world.ts";

function scenarios(repositories: () => StaffAccessRepositories): void {
  describe("given two projects with a query evaluation and the editor flag off for one", () => {
    /** @scenario "org.online_evaluations reads the editor flag per project now" */
    it("answers each project's flag and what decides its match", async () => {
      const withQuery = (projectId: string) =>
        monitor({
          id: `${projectId}_monitor`,
          projectId,
          query: SECRETS.query,
          matchPlan: judge.matchPlan,
        });
      const { w, call } = await worldWith({
        repositories: repositories(),
        projects: new Map([
          [
            ACME.id,
            [
              { id: "project_on", slug: "on" },
              { id: "project_off", slug: "off" },
            ],
          ],
        ]),
        monitors: {
          project_on: [withQuery("project_on")],
          project_off: [withQuery("project_off")],
        },
      });
      w.state.projectFlagsOff.add(`${EDITOR_FLAG}/project_off`);

      const { output } = await call({});

      expect(
        itemsOf(output).map(({ projectId, editorFlagOn, matchedBy }) => ({
          projectId,
          editorFlagOn,
          matchedBy,
        })),
      ).toEqual([
        { projectId: "project_off", editorFlagOn: false, matchedBy: "preconditions" },
        { projectId: "project_on", editorFlagOn: true, matchedBy: "query" },
      ]);
    });
  });

  describe("given Globex has online evaluations too", () => {
    /** @scenario "org.online_evaluations reads only the approved organization" */
    it("answers ACME's alone and refuses a Globex project as not found", async () => {
      const { call } = await worldWith({
        repositories: repositories(),
        monitors: {
          [ACME_PROJECT]: [judge],
          [GLOBEX_PROJECT]: [monitor({ id: "monitor_globex", projectId: GLOBEX_PROJECT })],
        },
      });

      const { output } = await call({});

      expect(itemsOf(output).map((row) => row.monitorId)).toEqual(["monitor_judge"]);
      await expect(codeOf(call({ projectId: GLOBEX_PROJECT }))).resolves.toBe(
        "staff_function_not_found",
      );
    });

    it("drops a monitor the store answers under another project", async () => {
      const { call } = await worldWith({
        repositories: repositories(),
        monitors: { [ACME_PROJECT]: [judge, monitor({ id: "stray", projectId: GLOBEX_PROJECT })] },
      });

      const { output } = await call({});

      expect(itemsOf(output).map((row) => row.monitorId)).toEqual(["monitor_judge"]);
    });
  });

  describe("given ACME holds three projects with an evaluation each", () => {
    /** @scenario "org.online_evaluations narrows to one project and pages" */
    it("narrows to the named project, and pages on with a cursor", async () => {
      const ids = ["project_a", "project_b", "project_c"];
      const { call } = await worldWith({
        repositories: repositories(),
        projects: new Map([[ACME.id, ids.map((id) => ({ id, slug: id }))]]),
        monitors: Object.fromEntries(
          ids.map((id) => [id, [monitor({ id: `${id}_m`, projectId: id })]]),
        ),
      });

      const narrowed = await call({ projectId: "project_b" });
      const first = await call({ limit: 2 });
      const cursor = (first.output as { nextCursor: string }).nextCursor;
      const second = await call({ limit: 2, cursor });

      expect(itemsOf(narrowed.output).map((row) => row.projectId)).toEqual(["project_b"]);
      expect(itemsOf(first.output).map((row) => row.projectId)).toEqual(["project_a", "project_b"]);
      expect(itemsOf(second.output).map((row) => row.projectId)).toEqual(["project_c"]);
      expect((second.output as { nextCursor: unknown }).nextCursor).toBeNull();
    });
  });

  describe("when the approval did not sign org.online_evaluations", () => {
    /** @scenario "org.online_evaluations is reached only through a signed approval" */
    it("refuses the call as not approved, and an ops:read request as a scope mismatch", async () => {
      const w = staffAccessWorld({ repositories: repositories() });
      const session = await redeemedSession({
        world: w,
        scopes: ["org:metadata"],
        functions: ["org.snapshot"],
      });
      const agent = await w.enrol();

      await expect(codeOf(w.app.callFunction({ session, name: NAME, input: {} }))).resolves.toBe(
        "staff_function_not_approved",
      );
      await expect(
        codeOf(
          w.app.createRequest({
            session: agent.session,
            body: requestBody({ scopes: ["ops:read"], functions: [NAME] }),
          }),
        ),
      ).resolves.toBe("staff_function_scope_mismatch");
    });
  });
}

describe("org.online_evaluations", () => {
  describe("given the memory repositories", () => {
    scenarios(() => MemoryStaffAccessRepositories.create());
  });
});

describe.skipIf(!hasPostgres)("org.online_evaluations on Postgres", () => {
  beforeAll(removeTestRows);
  afterAll(closePostgres);

  scenarios(postgresRepositories);
});
