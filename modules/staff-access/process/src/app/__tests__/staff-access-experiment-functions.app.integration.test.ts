/**
 * The experiment ops functions end to end through the module: request, passkey approval, redeem,
 * call. Experiment is a stand-in (support/staff-access-experiment-peers.ts).
 * @see modules/staff-access/specs/staff-access-functions-experiments.feature
 */
import { describe, expect, it } from "vitest";

import { MemoryStaffAccessRepositories } from "../../repositories/memory/memory.staff-access.repositories.ts";
import {
  ACME,
  codeOf,
  GLOBEX,
  redeemedSession,
  staffAccessWorld,
} from "./support/staff-access-world.ts";

const ACME_PROJECT = `${ACME.id}_project`;

/** ACME's project holding `ids` as experiments, and a caller for `org.experiments`. */
async function worldWith(ids: readonly string[]) {
  const w = staffAccessWorld({ repositories: MemoryStaffAccessRepositories.create() });
  w.state.experiments.kinds = ids.map((id) => ({ id, type: "EVALUATIONS_V3" }));
  const session = await redeemedSession({
    world: w,
    scopes: ["org:metadata"],
    functions: ["org.experiments"],
  });
  const call = (input: unknown) => w.app.callFunction({ session, name: "org.experiments", input });
  return { w, call };
}

describe("org.experiments", () => {
  describe("given an experiment with runs", () => {
    /** @scenario "org.experiments answers the size of each experiment in one project" */
    it("answers its id, type, counts, bytes and times and nothing else", async () => {
      const { w, call } = await worldWith(["experiment_1"]);
      w.state.experiments.sizes.set("experiment_1", {
        runs: 120,
        measuredRuns: 50,
        unfinishedRuns: 1,
        running: true,
        lastRunAt: Date.parse("2026-11-02T09:00:00Z"),
        rowsPerRunP95: 900,
        rowsPerRunMax: 5_000,
        targets: 4,
        evaluators: 3,
        metadataKeys: 6,
        biggestCellBytes: 2_000_000,
      });

      const answered = await call({ projectId: ACME_PROJECT });

      expect(answered.output).toEqual({
        items: [
          {
            experimentId: "experiment_1",
            type: "EVALUATIONS_V3",
            runs: 120,
            measuredRuns: 50,
            unfinishedRuns: 1,
            running: true,
            lastRunAt: "2026-11-02T09:00:00.000Z",
            rowsPerRunP95: 900,
            rowsPerRunMax: 5_000,
            targets: 4,
            evaluators: 3,
            metadataKeys: 6,
            biggestCellBytes: 2_000_000,
          },
        ],
        total: 1,
        truncated: false,
        nextCursor: null,
      });
      expect(w.state.experiments.kindAsks).toEqual([{ projectId: ACME_PROJECT }]);
    });
  });

  describe("given an experiment nobody has run", () => {
    /** @scenario "org.experiments answers an experiment without runs as zeros" */
    it("counts zero runs, names no run time and is not running", async () => {
      const { call } = await worldWith(["experiment_1"]);

      const answered = await call({ projectId: ACME_PROJECT });

      expect(answered.output).toMatchObject({
        items: [{ experimentId: "experiment_1", runs: 0, lastRunAt: null, running: false }],
      });
    });
  });

  describe("when the project belongs to another organization", () => {
    /** @scenario "org.experiments refuses a project of another organization" */
    it("refuses with staff_function_not_found and reads no experiment", async () => {
      const { w, call } = await worldWith(["experiment_1"]);

      const code = await codeOf(call({ projectId: `${GLOBEX.id}_project` }));

      expect(code).toBe("staff_function_not_found");
      expect(w.state.experiments.kindAsks).toEqual([]);
      expect(w.state.experiments.sizeAsks).toEqual([]);
    });
  });

  describe("given more experiments than one page holds", () => {
    /** @scenario "org.experiments measures only the experiments on the page asked for" */
    it("reads run sizes of the page's experiments only", async () => {
      const { w, call } = await worldWith(["experiment_3", "experiment_1", "experiment_2"]);

      const first = await call({ projectId: ACME_PROJECT, limit: 2 });
      const firstPage = first.output as { nextCursor: string | null };
      const second = await call({
        projectId: ACME_PROJECT,
        limit: 2,
        cursor: firstPage.nextCursor ?? "",
      });

      expect(first.output).toMatchObject({
        items: [{ experimentId: "experiment_1" }, { experimentId: "experiment_2" }],
        total: 3,
        truncated: true,
      });
      expect(second.output).toMatchObject({
        items: [{ experimentId: "experiment_3" }],
        total: 3,
        truncated: false,
        nextCursor: null,
      });
      expect(w.state.experiments.sizeAsks.map((ask) => ask.experimentIds)).toEqual([
        ["experiment_1", "experiment_2"],
        ["experiment_3"],
      ]);
    });
  });

  describe("when a page over 50 experiments is asked for", () => {
    /** @scenario "org.experiments refuses a page over 50 experiments" */
    it("refuses with staff_function_bad_input", async () => {
      const { w, call } = await worldWith(["experiment_1"]);

      const code = await codeOf(call({ projectId: ACME_PROJECT, limit: 51 }));

      expect(code).toBe("staff_function_bad_input");
      expect(w.state.experiments.kindAsks).toEqual([]);
    });
  });
});
