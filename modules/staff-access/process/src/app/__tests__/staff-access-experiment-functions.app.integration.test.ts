/**
 * The experiment ops functions end to end through the module: request, passkey approval, redeem,
 * call. Experiment is a stand-in (support/staff-access-experiment-peers.ts).
 * @see modules/staff-access/specs/staff-access-functions-experiments.feature
 */
import type { ExperimentRunSize } from "@langwatch/experiment-contract";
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
const RUN_AT = Date.parse("2026-11-02T09:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const KSUID_A = "experiment_000000DRmFX26ossOEUKVQ5vlTOQa";
const KSUID_B = "experiment_000000DRmFX26ossOEUKVQ5vlTOQb";
const KSUID_C = "experiment_000000DRmFX26ossOEUKVQ5vlTOQc";

const runSize = (over: Partial<ExperimentRunSize> = {}): ExperimentRunSize => ({
  runId: "calm-eager-owl",
  createdAt: RUN_AT,
  updatedAt: RUN_AT,
  finishedAt: null,
  stoppedAt: null,
  rows: 0,
  targets: 0,
  evaluators: 0,
  metadataKeys: 0,
  targetsBytes: 0,
  items: 0,
  itemsBytes: 0,
  biggestCellBytes: 0,
  ...over,
});
const totalsAt = (lastRunAt: number) => ({ runs: 1, unfinishedRuns: 0, running: false, lastRunAt });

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
  const trail = async () =>
    session.kind === "ops" ? w.repositories.events.findByRequest(session) : [];
  return { w, call, trail };
}

async function pageOfCall(call: Promise<{ output: unknown }>) {
  const { output } = await call;
  const { items, nextCursor } = output as {
    items: { experimentId: string }[];
    nextCursor: string | null;
  };
  return { items, ids: items.map((item) => item.experimentId), nextCursor };
}

describe("org.experiments", () => {
  describe("given an experiment with runs", () => {
    /** @scenario "org.experiments answers the size of each experiment in one project" */
    it("answers its id, type, counts, bytes and times and nothing else", async () => {
      const { w, call } = await worldWith([KSUID_A]);
      w.state.experiments.totals.set(KSUID_A, {
        runs: 120,
        unfinishedRuns: 1,
        running: true,
        lastRunAt: RUN_AT,
      });
      w.state.experiments.sizes.set(KSUID_A, {
        runs: [
          runSize({ runId: "calm-eager-owl", rows: 5_000, targetsBytes: 900, itemsBytes: 70 }),
          runSize({ runId: "calm-eager-fox", targets: 4, evaluators: 3, biggestCellBytes: 2_000 }),
        ],
        capped: true,
      });

      const answered = await call({ projectId: ACME_PROJECT });

      expect(answered.output).toEqual({
        items: [
          {
            experimentId: KSUID_A,
            type: "EVALUATIONS_V3",
            runs: 120,
            measuredRuns: 2,
            capped: true,
            unfinishedRuns: 1,
            running: true,
            lastRunAt: "2026-11-02T09:00:00.000Z",
            rowsPerRunP95: 5_000,
            rowsPerRunMax: 5_000,
            targets: 4,
            evaluators: 3,
            metadataKeys: 0,
            targetsBytes: 900,
            itemsBytes: 70,
            biggestCellBytes: 2_000,
          },
        ],
        total: 1,
        truncated: false,
        nextCursor: null,
        runs: null,
      });
      expect(w.state.experiments.kindAsks).toEqual([{ projectId: ACME_PROJECT }]);
    });
  });

  describe("given an experiment nobody has run", () => {
    /** @scenario "org.experiments answers an experiment without runs as zeros" */
    it("counts zero runs, names no run time and is not running", async () => {
      const { call } = await worldWith([KSUID_A]);

      const answered = await call({ projectId: ACME_PROJECT });

      expect(answered.output).toMatchObject({
        items: [{ experimentId: KSUID_A, runs: 0, lastRunAt: null, running: false }],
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
      const { w, call } = await worldWith([KSUID_C, KSUID_A, KSUID_B]);

      const first = await call({ projectId: ACME_PROJECT, limit: 2 });
      const firstPage = first.output as { nextCursor: string | null };
      const second = await call({
        projectId: ACME_PROJECT,
        limit: 2,
        cursor: firstPage.nextCursor ?? "",
      });

      expect(first.output).toMatchObject({
        items: [{ experimentId: KSUID_A }, { experimentId: KSUID_B }],
        total: 3,
        truncated: true,
      });
      expect(second.output).toMatchObject({
        items: [{ experimentId: KSUID_C }],
        total: 3,
        truncated: false,
        nextCursor: null,
      });
      expect(w.state.experiments.sizeAsks.map((ask) => ask.experimentIds)).toEqual([
        [KSUID_A, KSUID_B],
        [KSUID_C],
      ]);
    });
  });

  describe("given experiments last run on different days", () => {
    /** @scenario "org.experiments lists experiments by their last run" */
    it("answers the latest run first and the one never run last", async () => {
      const { w, call } = await worldWith([KSUID_A, KSUID_B, KSUID_C]);
      w.state.experiments.totals.set(KSUID_B, totalsAt(RUN_AT - DAY));
      w.state.experiments.totals.set(KSUID_C, totalsAt(RUN_AT));

      const answered = await call({ projectId: ACME_PROJECT });

      expect(answered.output).toMatchObject({
        items: [
          { experimentId: KSUID_C },
          { experimentId: KSUID_B },
          { experimentId: KSUID_A, lastRunAt: null },
        ],
      });
    });

    it("asks for the totals and the sizes under one deadline", async () => {
      const { w, call } = await worldWith([KSUID_A]);

      await call({ projectId: ACME_PROJECT });

      const { totalAsks, sizeAsks } = w.state.experiments;
      expect(totalAsks[0]?.deadlineAtMs).toBeGreaterThan(0);
      expect(sizeAsks[0]?.deadlineAtMs).toBe(totalAsks[0]?.deadlineAtMs);
    });
  });

  describe("given twelve experiments and no limit", () => {
    /** @scenario "org.experiments answers ten experiments unless asked for more" */
    it("answers ten and a cursor for the rest", async () => {
      const ids = Array.from(
        { length: 12 },
        (_, index) => `experiment_000000DRmFX26ossOEUKVQ5vlTO${String(index).padStart(2, "0")}`,
      );
      const { call } = await worldWith(ids);

      const { output } = await call({ projectId: ACME_PROJECT });

      const page = output as { items: unknown[]; nextCursor: string | null };
      expect(page).toMatchObject({ total: 12, truncated: true });
      expect(page.items).toHaveLength(10);
      expect(page.nextCursor).not.toBeNull();
    });
  });

  describe("when one experiment is named", () => {
    /** @scenario "org.experiments answers a row per run of one experiment" */
    it.each([
      { by: "its id", named: { experimentId: KSUID_A } },
      { by: "its slug", named: { slug: "acme-churn-model" } },
    ])("answers its runs by $by, newest first, and no slug", async ({ named }) => {
      const { w, call } = await worldWith([KSUID_A, KSUID_B]);
      w.state.experiments.kinds[0] = {
        id: KSUID_A,
        type: "EVALUATIONS_V3",
        slug: "acme-churn-model",
      };
      w.state.experiments.sizes.set(KSUID_A, {
        runs: [
          runSize({
            finishedAt: RUN_AT,
            rows: 900,
            targets: 2,
            evaluators: 1,
            items: 2_700,
            itemsBytes: 5_000_000,
            biggestCellBytes: 70_000,
          }),
          runSize({ runId: "calm-eager-fox", createdAt: RUN_AT - DAY, stoppedAt: RUN_AT }),
        ],
        capped: false,
      });

      const answered = await call({ projectId: ACME_PROJECT, ...named });

      expect(answered.output).toMatchObject({
        items: [{ experimentId: KSUID_A, measuredRuns: 2 }],
        total: 1,
        runs: [
          {
            runId: "calm-eager-owl",
            createdAt: "2026-11-02T09:00:00.000Z",
            finishedAt: "2026-11-02T09:00:00.000Z",
            stoppedAt: null,
            rows: 900,
            targets: 2,
            evaluators: 1,
            items: 2_700,
            itemsBytes: 5_000_000,
            biggestCellBytes: 70_000,
          },
          { runId: "calm-eager-fox", createdAt: "2026-11-01T09:00:00.000Z", finishedAt: null },
        ],
      });
      expect(JSON.stringify(answered)).not.toContain("churn");
      expect(w.state.experiments.totalAsks).toMatchObject([{ experimentIds: [KSUID_A] }]);
    });

    /** @scenario "org.experiments refuses an experiment the project does not hold" */
    it.each([{ experimentId: KSUID_C }, { slug: "no-such-slug" }])(
      "refuses %j with staff_function_not_found",
      async (named) => {
        const { w, call } = await worldWith([KSUID_A]);

        expect(await codeOf(call({ projectId: ACME_PROJECT, ...named }))).toBe(
          "staff_function_not_found",
        );
        expect(w.state.experiments.sizeAsks).toEqual([]);
      },
    );

    /** @scenario "org.experiments answers a digest of an id LangWatch did not make" */
    it("answers digests for chosen ids, and takes the digest as a name", async () => {
      const { w, call } = await worldWith(["ACME churn model"]);
      w.state.experiments.sizes.set("ACME churn model", {
        runs: [runSize({ runId: "monday with jane@acme.test" })],
        capped: false,
      });

      const listed = await call({ projectId: ACME_PROJECT });
      const [item] = (listed.output as { items: { experimentId: string }[] }).items;
      const named = await call({ projectId: ACME_PROJECT, experimentId: item?.experimentId });

      expect(item?.experimentId).toMatch(/^other:[0-9a-f]{16}$/);
      expect(named.output).toMatchObject({
        items: [{ experimentId: item?.experimentId }],
        runs: [{ runId: expect.stringMatching(/^other:[0-9a-f]{16}$/) }],
      });
      expect(JSON.stringify([listed, named])).not.toMatch(/churn|jane/);
    });
  });

  describe("when a call names a project", () => {
    /** @scenario "The trail names the project once the call is known to be the organization's" */
    it("records the organization's project on the trail row, and no other's", async () => {
      const { call, trail } = await worldWith([KSUID_A]);

      await call({ projectId: ACME_PROJECT });
      await codeOf(call({ projectId: `${GLOBEX.id}_project` }));

      const calls = (await trail()).filter((row) => row.functionName !== null);
      expect(calls.map(({ projectId, status }) => [status, projectId])).toEqual([
        [200, ACME_PROJECT],
        [404, null],
      ]);
    });
  });

  describe("when an experiment runs while the list is paged", () => {
    /** @scenario "org.experiments skips no experiment that runs while it is paged" */
    it("still answers it on the page it was on", async () => {
      const { w, call } = await worldWith([KSUID_A, KSUID_B, KSUID_C]);
      w.state.experiments.totals.set(KSUID_A, totalsAt(RUN_AT));
      w.state.experiments.totals.set(KSUID_B, totalsAt(RUN_AT - DAY));
      w.state.experiments.totals.set(KSUID_C, totalsAt(RUN_AT - 2 * DAY));
      const first = await pageOfCall(call({ projectId: ACME_PROJECT, limit: 2 }));
      const asOfMs = w.state.experiments.totalAsks[0]?.asOfMs ?? 0;
      w.state.experiments.runsBefore.set(KSUID_C, RUN_AT - 2 * DAY);
      w.state.experiments.totals.set(KSUID_C, totalsAt(asOfMs + 1_000));

      const second = await pageOfCall(
        call({ projectId: ACME_PROJECT, limit: 2, cursor: first.nextCursor }),
      );

      expect(first.ids).toEqual([KSUID_A, KSUID_B]);
      expect(second.ids).toEqual([KSUID_C]);
      expect(w.state.experiments.totalAsks.at(-1)?.asOfMs).toBe(asOfMs);
    });
  });

  describe("given two experiments and none named", () => {
    /** @scenario "org.experiments counts only the experiments the project holds" */
    it("asks for the counts of those two", async () => {
      const { w, call } = await worldWith([KSUID_A, KSUID_B]);

      await call({ projectId: ACME_PROJECT });

      expect(w.state.experiments.totalAsks).toMatchObject([{ experimentIds: [KSUID_A, KSUID_B] }]);
    });
  });

  describe("when counting the whole project passes a limit", () => {
    /** @scenario "org.experiments answers by id when counting the project passes a limit" */
    it("pages by id, counts each page alone and caps one past the limit", async () => {
      const { w, call } = await worldWith([KSUID_C, KSUID_A, KSUID_B]);
      w.state.experiments.countedAtMost = 2;
      w.state.experiments.totals.set(KSUID_B, totalsAt(RUN_AT));
      w.state.experiments.uncountable.add(KSUID_C);

      const first = await pageOfCall(call({ projectId: ACME_PROJECT, limit: 2 }));
      const second = await pageOfCall(
        call({ projectId: ACME_PROJECT, limit: 2, cursor: first.nextCursor }),
      );

      expect(first.items).toMatchObject([
        { experimentId: KSUID_A, runs: 0, capped: false },
        { experimentId: KSUID_B, runs: 1, capped: false, lastRunAt: "2026-11-02T09:00:00.000Z" },
      ]);
      expect(second.items).toMatchObject([
        { experimentId: KSUID_C, runs: 0, capped: true, rowsPerRunMax: 0, lastRunAt: null },
      ]);
      expect(second.nextCursor).toBeNull();
      expect(w.state.experiments.totalAsks.map((ask) => ask.experimentIds.length)).toEqual([
        3, 2, 1,
      ]);
    });

    /** @scenario "org.experiments refuses a last-run cursor once the project cannot be counted" */
    it("refuses a last-run cursor once the limit is passed on a later page", async () => {
      const { w, call } = await worldWith([KSUID_A, KSUID_B, KSUID_C]);
      w.state.experiments.totals.set(KSUID_C, totalsAt(RUN_AT));
      const first = await pageOfCall(call({ projectId: ACME_PROJECT, limit: 1 }));
      w.state.experiments.countedAtMost = 1;

      const second = call({ projectId: ACME_PROJECT, limit: 1, cursor: first.nextCursor });

      expect(first.ids).toEqual([KSUID_C]);
      expect(await codeOf(second)).toBe("staff_function_bad_cursor");
      const again = await pageOfCall(call({ projectId: ACME_PROJECT, limit: 1 }));
      expect(again.ids).toEqual([KSUID_A]);
    });

    it("refuses a cursor whose key no page ended on", async () => {
      const { call } = await worldWith([KSUID_A]);
      const cursor = Buffer.from(JSON.stringify({ f: "org.experiments", k: "zzz" }));

      expect(
        await codeOf(call({ projectId: ACME_PROJECT, cursor: cursor.toString("base64url") })),
      ).toBe("staff_function_bad_cursor");
    });
  });

  describe("given 501 experiments", () => {
    /** @scenario "org.experiments answers by id when the project holds more than 500 experiments" */
    it("pages by id and counts only the page", async () => {
      const ids = Array.from(
        { length: 501 },
        (_, index) => `experiment_000000DRmFX26ossOEUKVQ5vlT${String(index).padStart(3, "0")}`,
      );
      const { w, call } = await worldWith(ids);

      const page = await pageOfCall(call({ projectId: ACME_PROJECT, limit: 2 }));

      expect(page.ids).toEqual(ids.slice(0, 2));
      expect(w.state.experiments.totalAsks.map((ask) => ask.experimentIds)).toEqual([
        ids.slice(0, 2),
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
