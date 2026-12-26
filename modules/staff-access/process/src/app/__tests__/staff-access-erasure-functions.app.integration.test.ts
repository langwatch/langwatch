/**
 * The erasure ops functions end to end through the module: request, passkey approval, redeem,
 * call. Trace is a stand-in; what it counts and files is proven in the trace module.
 * @see modules/staff-access/specs/staff-access-functions-erasures.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import {
  ACME,
  codeOf,
  GLOBEX,
  redeemedSession,
  requestBody,
  staffAccessWorld,
} from "./support/staff-access-world.ts";

type World = ReturnType<typeof staffAccessWorld>;

const ACME_PROJECT = `${ACME.id}_project`;
const REQUEST = "traceerasure_first";
const LEFT = {
  checkedTraces: 9,
  projects: [
    { projectId: ACME_PROJECT, traces: 1, rows: 3 },
    { projectId: "another_project", traces: 1, rows: 2 },
  ],
  requests: [{ requestId: REQUEST, traces: 2, repeatedAs: null }],
  nextCursor: null,
};
const whole = <Item>(items: Item[]) => ({
  items,
  total: items.length,
  truncated: false,
  nextCursor: null,
});

function world(): World {
  return staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });
}

async function leftoversCaller(w: World) {
  const session = await redeemedSession({
    world: w,
    scopes: ["ops:read"],
    functions: ["platform.erasure_leftovers"],
  });
  return () => w.app.callFunction({ session, name: "platform.erasure_leftovers", input: {} });
}

async function supportCaller(w: World) {
  const session = await redeemedSession({
    world: w,
    scopes: ["org:support"],
    functions: ["traces.repeat_erasures"],
    typedOrganizationName: ACME.name,
  });
  return (input: unknown) => w.app.callFunction({ session, name: "traces.repeat_erasures", input });
}

const writesOf = (w: World) =>
  w.state.audit.filter(
    (row) => row.action === "staffAccess.write" && row.organizationId === ACME.id,
  );

describe("the erasure ops functions", () => {
  describe("given an ops:read session", () => {
    /** @scenario "platform.erasure_leftovers lists only the organizations with rows left" */
    it("answers ACME alone, with its sums, and files nothing", async () => {
      const w = world();
      w.state.erasures.left.set(ACME.id, LEFT);
      const call = await leftoversCaller(w);

      const { output } = await call();

      expect(output).toEqual(
        whole([
          {
            organizationId: ACME.id,
            checkedTraces: 9,
            tracesLeft: 2,
            rowsLeft: 5,
            isComplete: true,
          },
        ]),
      );
      expect(w.state.erasures.asks.map((ask) => ask.organizationId)).toContain(GLOBEX.id);
      expect(w.state.erasures.asks.filter((ask) => ask.start)).toEqual([]);
    });

    /** @scenario "platform.erasure_leftovers says when an organization was not checked to the end" */
    it("answers an organization with traces left to check as not complete", async () => {
      const w = world();
      w.state.erasures.left.set(ACME.id, {
        checkedTraces: 5_000,
        projects: [],
        requests: [],
        nextCursor: `${ACME_PROJECT}/trace_5000`,
      });
      const call = await leftoversCaller(w);

      expect((await call()).output).toMatchObject({
        items: [{ organizationId: ACME.id, tracesLeft: 0, isComplete: false }],
      });
    });
  });

  describe("given an org:support session on ACME", () => {
    /** @scenario "traces.repeat_erasures only counts unless asked to start" */
    it("answers the counts, asks about ACME only and files nothing", async () => {
      const w = world();
      w.state.erasures.left.set(ACME.id, LEFT);
      const call = await supportCaller(w);

      const { output } = await call({});

      expect(output).toEqual({
        checkedTraces: 9,
        projects: whole(LEFT.projects),
        requests: whole(LEFT.requests),
        nextCursor: null,
      });
      expect(w.state.erasures.asks).toHaveLength(1);
      expect(w.state.erasures.asks[0]).toMatchObject({ organizationId: ACME.id });
      expect(w.state.erasures.asks[0]?.start).toBeUndefined();
      expect(writesOf(w)[0]).toMatchObject({
        metadata: { functionName: "traces.repeat_erasures" },
      });
    });

    /** @scenario "traces.repeat_erasures files the erasures again after its audit row" */
    it("writes the audit row, then asks trace to file, and answers the new request", async () => {
      const w = world();
      w.state.erasures.left.set(ACME.id, {
        ...LEFT,
        requests: [{ requestId: REQUEST, traces: 2, repeatedAs: "traceerasure_second" }],
      });
      const call = await supportCaller(w);

      const { output } = await call({ projectId: ACME_PROJECT, start: true });

      expect(output).toMatchObject({
        requests: { items: [{ requestId: REQUEST, repeatedAs: "traceerasure_second" }] },
      });
      const [ask] = w.state.erasures.asks;
      expect(ask).toMatchObject({ organizationId: ACME.id, projectId: ACME_PROJECT, start: true });
      expect(writesOf(w)).toHaveLength(1);
      expect(w.state.audit.indexOf(writesOf(w)[0]!)).toBeLessThan(ask?.auditRowsBefore ?? 0);
    });

    /** @scenario "traces.repeat_erasures goes on from a cursor of any length" */
    it("takes back its own nextCursor when the trace ID in it is very long", async () => {
      const w = world();
      const nextCursor = `${ACME_PROJECT}/${"t".repeat(5_000)}`;
      w.state.erasures.left.set(ACME.id, { ...LEFT, nextCursor });
      const call = await supportCaller(w);

      const { output } = await call({});
      await call({ cursor: Reflect.get(Object(output), "nextCursor") });

      expect(w.state.erasures.asks[1]).toMatchObject({ cursor: nextCursor });
    });

    /** @scenario "traces.repeat_erasures refuses a project of another organization" */
    it("refuses another organization's project and asks trace nothing", async () => {
      const w = world();
      const call = await supportCaller(w);

      await expect(codeOf(call({ projectId: `${GLOBEX.id}_project`, start: true }))).resolves.toBe(
        "staff_function_not_found",
      );
      expect(w.state.erasures.asks).toEqual([]);
    });
  });

  describe("given a request that does not hold org:support", () => {
    /** @scenario "traces.repeat_erasures is reached only by an org:support approval" */
    it("refuses a request naming traces.repeat_erasures", async () => {
      const w = world();
      const agent = await w.enrol();

      for (const scopes of [["org:metadata"], ["org:content"], ["ops:read"]] as const) {
        await expect(
          codeOf(
            w.app.createRequest({
              session: agent.session,
              body: requestBody({ scopes: [...scopes], functions: ["traces.repeat_erasures"] }),
            }),
          ),
        ).resolves.toBe("staff_function_scope_mismatch");
      }
    });
  });
});
