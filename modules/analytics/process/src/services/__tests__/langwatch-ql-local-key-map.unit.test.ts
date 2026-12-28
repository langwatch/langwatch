/** @see specs/lwql/isolation.feature */
import { describe, expect, it, vi } from "vitest";

import {
  LWQL_LOCAL_COPY_HELD_MS,
  LWQL_REPLICA_LAG_MS,
  LwqlLocalKeyMapService,
} from "../langwatch-ql-local-key-map.service.ts";

const SERVER = {
  organizationId: "placement_free1",
  url: "https://app:route-secret@managed.invalid:8443/free1",
  database: "free1",
};

class Uncovered extends Error {}

/** One process: a clock the test moves, and PostgreSQL's keys as a set of project ids. */
function processOver({ keys = [], copyTakes }: { keys?: string[]; copyTakes?: Promise<void> }) {
  let now = 1_000_000;
  const held = new Set<string>();
  const warn = vi.fn();
  const close = vi.fn(() => Promise.resolve());
  const copyProjects = vi.fn(async ({ projectIds }: { projectIds: readonly string[] }) => {
    await copyTakes;
    for (const id of projectIds) if (keys.includes(id)) held.add(id);
  });
  const service = LwqlLocalKeyMapService.create({
    openRepository: () => ({ repository: { copyProjects }, close }),
    now: () => now,
    sleep: (ms) => {
      now += ms;
      return Promise.resolve();
    },
    logger: { warn },
  });
  const run = ({
    projectIds,
    isVisible = () => true,
  }: {
    projectIds: string[];
    /** Whether the replica that answers has received the rows the server holds. */
    isVisible?: () => boolean;
  }) =>
    service.run({
      ...SERVER,
      projectIds,
      send: async () => {
        const isCovered = projectIds.every((id) => held.has(id));
        if (isCovered && isVisible()) return "answered";
        throw new Uncovered("not covered");
      },
      isUncovered: (error) => error instanceof Uncovered,
    });
  const asked = () => copyProjects.mock.calls.map(([{ projectIds }]) => projectIds);
  const pass = (ms: number) => {
    now += ms;
  };
  return { run, asked, pass, copyProjects, close, warn, now: () => now };
}

describe("given a server with a local key map", () => {
  describe("when a run finds its project's row missing", () => {
    /** @scenario "The first run of a new project copies its key row" */
    it("copies the row, answers, and asks for nothing on the next run", async () => {
      const { run, asked, close } = processOver({ keys: ["new"] });

      expect(await run({ projectIds: ["new"] })).toBe("answered");
      expect(await run({ projectIds: ["new"] })).toBe("answered");

      expect(asked()).toEqual([["new"]]);
      expect(close).toHaveBeenCalledTimes(1);
    });
  });

  describe("when more runs arrive while a copy runs", () => {
    /** @scenario "Runs that wait for one project share one copy" */
    it("asks for the first project once, and for the others in the next copy", async () => {
      let finish = () => {};
      const copyTakes = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const { run, asked } = processOver({ keys: ["one", "two", "three"], copyTakes });

      const first = [run({ projectIds: ["one"] }), run({ projectIds: ["one"] })];
      await vi.waitFor(() => expect(asked()).toEqual([["one"]]));
      const later = [
        run({ projectIds: ["one"] }),
        run({ projectIds: ["two"] }),
        run({ projectIds: ["one", "three"] }),
      ];
      finish();

      expect(await Promise.all([...first, ...later])).toEqual(Array(5).fill("answered"));
      expect(asked()).toEqual([["one"], ["two", "three"]]);
    });
  });

  describe("when a run names a project that PostgreSQL does not know", () => {
    /** @scenario "A project that PostgreSQL does not know is asked for once in a while, not on every run" */
    it("asks once while the answer is held, refuses every run, and asks again later", async () => {
      const { run, asked, pass } = processOver({ keys: ["known"] });

      for (let count = 0; count < 20; count++) {
        await expect(run({ projectIds: ["unknown"] })).rejects.toThrow("not covered");
      }
      expect(asked()).toEqual([["unknown"]]);

      expect(await run({ projectIds: ["known"] })).toBe("answered");
      pass(LWQL_LOCAL_COPY_HELD_MS);
      await expect(run({ projectIds: ["unknown", "known"] })).rejects.toThrow("not covered");
      expect(asked()).toEqual([["unknown"], ["known"], ["unknown", "known"]]);
    });
  });

  describe("when the replica that answers has not received the row", () => {
    /** @scenario "A run waits for a replica that has not received the copied row yet" */
    it("answers once the replica has it, with one copy", async () => {
      const { run, asked } = processOver({ keys: ["new"] });
      let reads = 0;

      const answer = await run({ projectIds: ["new"], isVisible: () => ++reads > 2 });

      expect(answer).toBe("answered");
      expect(asked()).toEqual([["new"]]);
    });

    /** @scenario "A run waits for a replica that has not received the copied row yet" */
    it("refuses with the check's own refusal when it takes too long", async () => {
      const { run, asked, now } = processOver({ keys: ["new"] });
      const startedAt = now();

      await expect(run({ projectIds: ["new"], isVisible: () => false })).rejects.toThrow(
        "not covered",
      );

      expect(now() - startedAt).toBeLessThanOrEqual(LWQL_REPLICA_LAG_MS);
      expect(asked()).toEqual([["new"]]);
    });
  });

  describe("when PostgreSQL cannot be read", () => {
    /** @scenario "A copy that cannot read PostgreSQL refuses the run, never answers it empty" */
    it("refuses with the check's refusal, warns without the route, and asks again later", async () => {
      const { run, asked, pass, copyProjects, close, warn } = processOver({ keys: ["new"] });
      copyProjects.mockRejectedValueOnce(new Error(`refused at ${SERVER.url}`));

      await expect(run({ projectIds: ["new"] })).rejects.toThrow("not covered");
      await expect(run({ projectIds: ["new"] })).rejects.toThrow("not covered");
      expect(asked()).toEqual([["new"]]);
      expect(close).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(warn.mock.calls)).not.toContain("route-secret");

      pass(LWQL_LOCAL_COPY_HELD_MS);
      expect(await run({ projectIds: ["new"] })).toBe("answered");
    });
  });

  describe("when a run fails for another reason", () => {
    /** @scenario "A copy that cannot read PostgreSQL refuses the run, never answers it empty" */
    it("reports that failure and copies nothing", async () => {
      const openRepository = vi.fn(() => {
        throw new Error("no copy expected");
      });
      const service = LwqlLocalKeyMapService.create({ openRepository });

      await expect(
        service.run({
          ...SERVER,
          projectIds: ["one"],
          send: () => Promise.reject(new Error("syntax")),
          isUncovered: (error) => error instanceof Uncovered,
        }),
      ).rejects.toThrow("syntax");
      expect(openRepository).not.toHaveBeenCalled();
    });
  });
});
