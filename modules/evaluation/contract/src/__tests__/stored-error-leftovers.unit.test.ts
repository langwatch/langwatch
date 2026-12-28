/** Spec: modules/evaluation/specs/evaluation-service.feature */
import { describe, expect, it } from "vitest";

import {
  deleteExpiredStoredErrors,
  listStoredErrorLeftovers,
  surveyStoredErrors,
  type StoredErrorLeftoverRows,
  type StoredErrorVersion,
} from "../stored-error-leftovers.ts";
import type { StoredErrorRow } from "../stored-error-redaction.ts";

type Row = StoredErrorRow & { text: string; version: string };
type Stored = StoredErrorVersion & { text: string };

const PROJECT = "project_a";

const version = (key: string, over: Partial<Stored> = {}): Stored => ({
  key,
  week: 202610,
  version: "1000",
  isPastRetention: false,
  isWeekEdge: false,
  text: "leaked",
  ...over,
});
const expired = (key: string, over: Partial<Stored> = {}) =>
  version(key, { isPastRetention: true, ...over });

/** Projects of stored versions, one row a page; a week shows each row's newest version there. */
function world(projects: Record<string, Stored[]>, unreachable: string[] = []) {
  const deletes: { tenantId: string; week: number; keys: readonly string[] }[] = [];
  const newestRows = (tenantId: string, week: number): Row[] => {
    const inWeek = projects[tenantId]!.filter((stored) => stored.week === week);
    const oldestFirst = inWeek.toSorted((a, b) => Number(a.version) - Number(b.version));
    return [...new Map(oldestFirst.map((stored) => [stored.key, stored])).values()]
      .map(({ key, text, version }) => ({ key, traceIds: [], text, version }))
      .toSorted((a, b) => a.key.localeCompare(b.key));
  };
  const rows: StoredErrorLeftoverRows<Row> = {
    findTenantsWithSecretShapedErrors: async ({ afterTenantId, limit }) =>
      Object.keys(projects)
        .filter((id) => id > afterTenantId)
        .slice(0, limit),
    findWeeks: async ({ tenantId }) => {
      if (unreachable.includes(tenantId)) {
        const error = new Error("no route");
        error.name = "UnknownTenantError";
        throw Object.assign(error, { tenantId });
      }
      return [...new Set(projects[tenantId]!.map(({ week }) => week))].toSorted((a, b) => a - b);
    },
    findRowsWithSecretShapedErrors: async ({ tenantId, week, afterKey }) => {
      const [row] = newestRows(tenantId, week).filter(({ key }) => key > afterKey);
      return { rows: row ? [row] : [], nextKey: row?.key ?? null };
    },
    findVersions: async ({ tenantId, keys }) =>
      projects[tenantId]!.filter(({ key }) => keys.includes(key)),
    findNewestRows: async ({ tenantId, week, keys }) =>
      newestRows(tenantId, week).filter(({ key }) => keys.includes(key)),
    deleteExpiredRows: async ({ tenantId, week, versions }) => {
      deletes.push({ tenantId, week, keys: versions.map(({ key }) => key) });
      const isNamed = (stored: Stored) =>
        versions.some(({ key, version }) => key === stored.key && version === stored.version);
      projects[tenantId] = projects[tenantId]!.filter(
        (stored) => stored.week !== week || !isNamed(stored) || !stored.isPastRetention,
      );
    },
  };
  const reads = { rows, redact: (row: Row): Row => ({ ...row, text: "redacted" }) };
  const run = { ...reads, tenantId: PROJECT, signal: new AbortController().signal };
  const deleteExpired = async (over: Partial<typeof reads> = {}, waits: number[] = []) => {
    const deleted: number[] = [];
    await deleteExpiredStoredErrors({
      ...run,
      ...over,
      onDeleted: (count) => deleted.push(count),
      wait: async (ms) => void waits.push(ms),
    });
    return deleted;
  };
  return { reads, run, deletes, deleteExpired, stored: () => projects[PROJECT]! };
}

describe("the rows a stored-error cleanup leaves", () => {
  /** @scenario "The stored-error task says why it keeps each row" */
  it("counts one row per reason, with its week, and writes nothing", async () => {
    const { run, deletes } = world({
      [PROJECT]: [
        version("clean", { text: "redacted" }),
        version("edge", { isWeekEdge: true }),
        expired("old", { week: 202601 }),
        version("rewritable"),
        version("tied"),
        version("tied", { week: 202611, version: "1001", text: "redacted" }),
      ],
    });

    expect(await surveyStoredErrors(run)).toEqual({
      keyLikeRows: 4,
      rewritable: 1,
      pastRetention: 1,
      weekEdge: 1,
      tiedVersion: 1,
      deletable: 1,
      keptByWeek: [
        { week: 202601, reason: "past_retention", rows: 1 },
        { week: 202610, reason: "week_edge", rows: 1 },
        { week: 202610, reason: "tied_version", rows: 1 },
      ],
      oldestWeek: 202601,
      isComplete: true,
    });
    expect(deletes).toEqual([]);
  });

  /** @scenario "The stored-error task deletes no row that is still within its retention" */
  it("keeps a row whose earlier version would show again, and an edge row within retention", async () => {
    const { run, deletes, deleteExpired } = world({
      [PROJECT]: [
        version("earlier", { version: "900" }),
        expired("earlier"),
        version("edge", { isWeekEdge: true }),
        version("edge", { week: 202611, version: "2000", text: "redacted" }),
        version("kept"),
      ],
    });

    expect(await surveyStoredErrors(run)).toMatchObject({
      rewritable: 1,
      pastRetention: 1,
      weekEdge: 1,
      deletable: 0,
    });
    expect(await deleteExpired()).toEqual([]);
    expect(deletes).toEqual([]);
  });

  /** @scenario "The stored-error task deletes only the versions it read" */
  it("keeps a clean version stored after the texts were read, expired or not", async () => {
    for (const isPastRetention of [true, false]) {
      const { reads, deletes, deleteExpired, stored } = world({ [PROJECT]: [expired("row")] });
      const clean = version("row", { version: "1001", text: "redacted", isPastRetention });
      const findVersions: typeof reads.rows.findVersions = (params) => {
        if (stored().length === 1) stored().push(clean);
        return reads.rows.findVersions(params);
      };

      expect(await deleteExpired({ rows: { ...reads.rows, findVersions } })).toEqual([]);
      expect(deletes).toEqual([]);
    }
  });

  /** @scenario "The stored-error task sends one delete per week and waits for each" */
  it("deletes a week's pages at once, and asks for a running delete again after its wait", async () => {
    const { reads, deletes, deleteExpired } = world({
      [PROJECT]: [
        expired("a"),
        expired("b"),
        version("c"),
        expired("d", { week: 202611 }),
        ...Array.from({ length: 501 }, (_, at) => expired(`e_${1_000 + at}`, { week: 202612 })),
      ],
    });
    const waits: number[] = [];
    const asked: unknown[] = [];
    const deleteExpiredRows: typeof reads.rows.deleteExpiredRows = async (params) => {
      asked.push(params);
      if (asked.length === 1) {
        throw Object.assign(new Error("still runs"), { waiting: true, retryAfterMs: 15_000 });
      }
      return reads.rows.deleteExpiredRows(params);
    };

    const deleted = await deleteExpired({ rows: { ...reads.rows, deleteExpiredRows } }, waits);

    expect(deleted).toEqual([2, 1, 500, 1]);
    expect(waits).toEqual([15_000]);
    expect(asked[1]).toEqual(asked[0]);
    expect(deletes.slice(0, 2)).toEqual([
      { tenantId: PROJECT, week: 202610, keys: ["a", "b"] },
      { tenantId: PROJECT, week: 202611, keys: ["d"] },
    ]);
  });

  /** @scenario "The stored-error task deletes a row no copy could replace only when a clean one exists" */
  it("asks for a newer version without a key before it deletes an edge or tied row", async () => {
    const edge = { isWeekEdge: true };
    const later = { week: 202611, version: "1001" };
    const { run, deletes, deleteExpired } = world({
      [PROJECT]: [
        expired("a_alone", edge),
        expired("b_replaced", edge),
        version("b_replaced", { ...later, text: "redacted" }),
        expired("c_leaked_again", edge),
        version("c_leaked_again", later),
        expired("d_tied"),
        version("d_tied", { ...later, text: "redacted" }),
        expired("e_older_copy", edge),
        version("e_older_copy", { week: 202609, version: "500", text: "redacted" }),
      ],
    });

    expect(await surveyStoredErrors(run)).toMatchObject({
      weekEdge: 4,
      tiedVersion: 1,
      deletable: 2,
    });
    expect(await deleteExpired()).toEqual([2]);
    expect(deletes.flatMap(({ week, keys }) => keys.map((key) => [week, key]))).toEqual([
      [202610, "b_replaced"],
      [202610, "d_tied"],
    ]);
  });

  /** @scenario "Projects whose stored errors still hold a key are listed with counts only" */
  it("lists the projects with such rows and the ones it could not reach", async () => {
    const { reads } = world(
      {
        project_a: [expired("row_1"), version("row_2")],
        project_b: [version("row_3", { text: "redacted" })],
        project_c: [version("row_4")],
        project_d: Array.from({ length: 30 }, (_, at) => version(`row_${100 + at}`)),
      },
      ["project_c"],
    );

    const first = await listStoredErrorLeftovers({ ...reads, limit: 2 });
    expect(first).toMatchObject({
      projects: [
        { projectId: "project_a", isReachable: true, keyLikeRows: 2, deletable: 1 },
        { projectId: "project_c", isReachable: false, keyLikeRows: 0, isComplete: false },
      ],
      nextProjectId: "project_c",
    });
    expect(JSON.stringify(first)).not.toMatch(/row_|leaked/);

    const rest = { ...reads, limit: 2, afterProjectId: "project_c" };
    expect(await listStoredErrorLeftovers(rest)).toMatchObject({
      projects: [{ projectId: "project_d", keyLikeRows: 25, isComplete: false }],
      nextProjectId: null,
    });
    const one = await listStoredErrorLeftovers({ ...reads, limit: 2, projectId: "project_a" });
    expect(one.projects.map(({ projectId }) => projectId)).toEqual(["project_a"]);
    expect(one.nextProjectId).toBeNull();
  });

  /** @scenario "A listing of stored-error leftovers counts only pages with rows towards its limit" */
  it("finds a row in a project's fortieth week, and reads no page past the limit", async () => {
    const weeks = Array.from({ length: 40 }, (_, at) => 202601 + at);
    const { reads } = world({ [PROJECT]: [version("late", { week: weeks.at(-1)! })] });
    let pagesRead = 0;
    const rows = {
      ...reads.rows,
      findWeeks: async () => weeks,
      findRowsWithSecretShapedErrors: (
        params: Parameters<typeof reads.rows.findRowsWithSecretShapedErrors>[0],
      ) => {
        pagesRead += 1;
        return reads.rows.findRowsWithSecretShapedErrors(params);
      },
    };

    const { projects } = await listStoredErrorLeftovers({ ...reads, rows, limit: 1 });
    expect(projects).toMatchObject([{ keyLikeRows: 1, oldestWeek: 202640, isComplete: true }]);

    pagesRead = 0;
    const { run } = world({ [PROJECT]: [version("a"), version("b"), version("c")] });
    const limited = { ...run, rows: { ...rows, ...run.rows }, maxPages: 2 };
    limited.rows.findRowsWithSecretShapedErrors = (params) => {
      pagesRead += 1;
      return run.rows.findRowsWithSecretShapedErrors(params);
    };
    expect(await surveyStoredErrors(limited)).toMatchObject({ keyLikeRows: 2, isComplete: false });
    expect(pagesRead).toBe(2);
  });

  /** @scenario "A listing of stored-error leftovers finds its projects once and stops when its time is up" */
  it("passes clean projects in one call, and ends early with the project to read on from", async () => {
    const clean = Object.fromEntries(
      Array.from({ length: 30 }, (_, at) => [
        `project_${100 + at}`,
        [version("row", { text: "redacted" })],
      ]),
    );
    const { reads } = world({ ...clean, project_200: [version("row")] });
    let listings = 0;
    const rows = {
      ...reads.rows,
      findTenantsWithSecretShapedErrors: (
        params: Parameters<typeof reads.rows.findTenantsWithSecretShapedErrors>[0],
      ) => {
        listings += 1;
        return reads.rows.findTenantsWithSecretShapedErrors(params);
      },
    };

    const all = await listStoredErrorLeftovers({ ...reads, rows, limit: 2 });
    expect(all).toMatchObject({ projects: [{ projectId: "project_200" }], nextProjectId: null });
    expect(listings).toBe(1);

    let ms = 0;
    const clock = () => (ms += 9_000);
    const early = await listStoredErrorLeftovers({ ...reads, limit: 2, clock });
    expect(early).toEqual({ projects: [], nextProjectId: "project_102" });
  });
});
