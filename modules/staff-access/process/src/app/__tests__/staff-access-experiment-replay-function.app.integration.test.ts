/**
 * The write ops function `experiments.replay_runs` end to end through the module: an
 * `org:support` request naming it, passkey approval, redeem, call. Ops is a stand-in.
 * @see modules/staff-access/specs/staff-access-functions-experiments.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import {
  ACME,
  codeOf,
  GLOBEX,
  OLIVIA,
  redeemedSession,
  requestBody,
  staffAccessWorld,
} from "./support/staff-access-world.ts";

type World = ReturnType<typeof staffAccessWorld>;

const ACME_PROJECT = `${ACME.id}_project`;
const RUN_STATE = "experimentRunState";

function world(): World {
  return staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });
}

/** A redeemed `org:support` session on ACME that names `experiments.replay_runs`. */
async function supportCaller(w: World) {
  const session = await redeemedSession({
    world: w,
    scopes: ["org:support"],
    functions: ["experiments.replay_runs"],
    typedOrganizationName: ACME.name,
  });
  return (input: unknown) =>
    w.app.callFunction({ session, name: "experiments.replay_runs", input });
}

const writesOf = (w: World) =>
  w.state.audit.filter(
    (row) => row.action === "staffAccess.write" && row.organizationId === ACME.id,
  );

describe("the experiments.replay_runs write function", () => {
  describe("given a redeemed org:support session on ACME and runs in ACME's event log", () => {
    /** @scenario "experiments.replay_runs only counts the organization's runs unless asked to start" */
    it("answers the runs per project and starts nothing without start", async () => {
      const w = world();
      w.state.replay.runsByTenant.set(ACME_PROJECT, 12).set(`${GLOBEX.id}_project`, 99);
      const call = await supportCaller(w);

      const answered = await call({});

      expect(answered.output).toEqual({
        runs: 12,
        projects: {
          items: [{ projectId: ACME_PROJECT, runs: 12 }],
          total: 1,
          truncated: false,
          nextCursor: null,
        },
        replayRunId: null,
      });
      expect(w.state.replay.discoveries).toEqual([
        {
          projectionNames: [RUN_STATE],
          since: "1970-01-01T00:00:00.000Z",
          tenantIds: [ACME_PROJECT],
        },
      ]);
      expect(w.state.replay.starts).toEqual([]);
      expect(writesOf(w)[0]).toMatchObject({
        userId: OLIVIA,
        metadata: { functionName: "experiments.replay_runs" },
      });
    });

    /** @scenario "experiments.replay_runs starts one replay of the run state lane for the organization's projects" */
    it("starts one full replay of the run state lane from the time asked, after the audit row", async () => {
      const w = world();
      w.state.replay.runsByTenant.set(ACME_PROJECT, 3);
      const call = await supportCaller(w);

      const answered = await call({
        projectId: ACME_PROJECT,
        since: "2026-09-01T00:00:00Z",
        start: true,
      });

      expect(answered.output).toMatchObject({ runs: 3, replayRunId: "replayrun_1" });
      expect(w.state.replay.starts).toHaveLength(1);
      const [started] = w.state.replay.starts;
      expect(started).toMatchObject({
        projectionNames: [RUN_STATE],
        since: "2026-09-01T00:00:00Z",
        tenantIds: [ACME_PROJECT],
        fullRebuild: true,
        requestedByUserId: OLIVIA,
      });
      expect(started?.description).toContain(ACME.id);
      expect(writesOf(w)).toHaveLength(1);
      expect(w.state.audit.indexOf(writesOf(w)[0]!)).toBeLessThan(started?.auditRowsBefore ?? 0);
    });

    /** @scenario "experiments.replay_runs replays nothing for an organization or window without runs" */
    it("answers zero runs and starts no replay when the window holds none", async () => {
      const w = world();
      const call = await supportCaller(w);

      const answered = await call({ start: true });

      expect(answered.output).toEqual({
        runs: 0,
        projects: { items: [], total: 0, truncated: false, nextCursor: null },
        replayRunId: null,
      });
      expect(w.state.replay.starts).toEqual([]);
    });

    /** @scenario "experiments.replay_runs refuses a project of another organization" */
    it("refuses another organization's project and asks ops nothing", async () => {
      const w = world();
      w.state.replay.runsByTenant.set(`${GLOBEX.id}_project`, 5);
      const call = await supportCaller(w);

      await expect(codeOf(call({ projectId: `${GLOBEX.id}_project`, start: true }))).resolves.toBe(
        "staff_function_not_found",
      );
      expect(w.state.replay.discoveries).toEqual([]);
      expect(w.state.replay.starts).toEqual([]);
    });
  });

  describe("given a request that does not hold org:support", () => {
    /** @scenario "experiments.replay_runs is reached only by an org:support approval" */
    it("refuses an org:metadata or org:content request naming it", async () => {
      const w = world();
      const agent = await w.enrol();

      for (const scopes of [["org:metadata"], ["org:content"]] as const) {
        await expect(
          codeOf(
            w.app.createRequest({
              session: agent.session,
              body: requestBody({ scopes: [...scopes], functions: ["experiments.replay_runs"] }),
            }),
          ),
        ).resolves.toBe("staff_function_scope_mismatch");
      }
    });
  });
});
