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

type Row = StoredErrorRow & { text: string };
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
      .map(({ key, text }) => ({ key, traceIds: [], text }))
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
    deleteExpiredRows: async ({ tenantId, week, keys }) => {
      deletes.push({ tenantId, week, keys });
      projects[tenantId] = projects[tenantId]!.filter(
        (stored) => stored.week !== week || !keys.includes(stored.key) || !stored.isPastRetention,
      );
    },
  };
  const reads = { rows, redact: (row: Row): Row => ({ ...row, text: "redacted" }) };
  const run = { ...reads, tenantId: PROJECT, signal: new AbortController().signal };
  return { reads, run, deletes, keys: () => projects[PROJECT]!.map(({ key }) => key) };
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
    const { run, deletes } = world({
      [PROJECT]: [
        version("earlier", { version: "900" }),
        expired("earlier"),
        version("edge", { isWeekEdge: true }),
        version("edge", { week: 202611, version: "2000", text: "redacted" }),
        version("kept"),
      ],
    });

    expect(await surveyStoredErrors(run)).toMatchObject({ pastRetention: 0, deletable: 0 });
    expect(await deleteExpiredStoredErrors(run)).toBe(0);
    expect(deletes).toEqual([]);
  });

  /** @scenario "The stored-error task deletes a row no copy could replace only when a clean one exists" */
  it("asks for a newer version without a key before it deletes an edge or tied row", async () => {
    const edge = { isWeekEdge: true };
    const later = { week: 202611, version: "1001" };
    const { run, deletes } = world({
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
    expect(await deleteExpiredStoredErrors(run)).toBe(2);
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

    const first = await listStoredErrorLeftovers({ ...reads, limit: 3 });
    expect(first).toMatchObject({
      projects: [
        { projectId: "project_a", isReachable: true, keyLikeRows: 2, deletable: 1 },
        { projectId: "project_c", isReachable: false, keyLikeRows: 0, isComplete: false },
      ],
      nextProjectId: "project_c",
    });
    expect(JSON.stringify(first)).not.toMatch(/row_|leaked/);

    const rest = { ...reads, limit: 3, afterProjectId: "project_c" };
    expect(await listStoredErrorLeftovers(rest)).toMatchObject({
      projects: [{ projectId: "project_d", keyLikeRows: 25, isComplete: false }],
      nextProjectId: null,
    });
    const one = await listStoredErrorLeftovers({ ...reads, limit: 3, projectId: "project_a" });
    expect(one.projects.map(({ projectId }) => projectId)).toEqual(["project_a"]);
    expect(one.nextProjectId).toBeNull();
  });
});
