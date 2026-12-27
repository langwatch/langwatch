/** Spec: modules/evaluation/specs/evaluation-service.feature */
import { describe, expect, it } from "vitest";

import { deleteExpiredStoredErrors, surveyStoredErrors } from "../stored-error-leftovers.ts";
import {
  redactStoredErrorsOfProjects,
  type StoredErrorProjectOutcome,
} from "../stored-error-project-redaction.ts";
import { redactStoredErrorTexts, type StoredErrorRow } from "../stored-error-redaction.ts";

type Row = StoredErrorRow & { text: string; version: string; week?: number; isExpired?: boolean };

const leaked = (key: string): Row => ({
  key,
  traceIds: [`trace_${key}`],
  version: "1",
  text: "leaked",
});

/** Two projects over the real sweep; a rewrite of the row `failing` throws, naming its key. */
function world({
  failing,
  erased = [],
  failedLookups = 0,
  refusal = "Error",
  isExpired = false,
  failingDelete,
}: {
  failing?: string;
  erased?: string[];
  failedLookups?: number;
  refusal?: string;
  isExpired?: boolean;
  /** Which delete fails, counted from one; each project's rows are then a row a week. */
  failingDelete?: number;
} = {}) {
  const tables: Record<string, Row[]> = {
    project_a: [leaked("a1"), leaked("a2")],
    project_b: [leaked("b1")],
  };
  if (failingDelete !== undefined) {
    tables.project_a = tables.project_a!.map((row, at) => ({
      ...row,
      week: at + 1,
      isExpired: true,
    }));
  }
  if (isExpired) for (const rows of Object.values(tables)) rows[0]!.isExpired = true;
  const outcomes: StoredErrorProjectOutcome[] = [];
  let reads = 0;
  let lookups = 0;
  let deletes = 0;
  const waits: number[] = [];
  const findWeeks = async ({ afterWeek }: { afterWeek: number }) =>
    [1, 2].filter((week) => week > afterWeek);
  const findLeaked = async ({ tenantId, week }: { tenantId: string; week: number }) => {
    reads += 1;
    const rows = tables[tenantId]!.filter(
      (row) => row.text === "leaked" && (row.week ?? 1) === week,
    );
    return { rows, nextKey: null };
  };
  const leftovers = {
    redact: (row: Row): Row => ({ ...row, text: "redacted" }),
    rows: {
      findTenantsWithSecretShapedErrors: () => Promise.reject(new Error("lists every tenant")),
      findWeeks,
      findRowsWithSecretShapedErrors: findLeaked,
      findVersions: async ({ tenantId }: { tenantId: string }) =>
        tables[tenantId]!.map(({ key, week = 1, isExpired: isPastRetention = false }) => ({
          key,
          week,
          version: "1",
          isPastRetention,
          isWeekEdge: false,
        })),
      findNewestRows: async () => [],
      deleteExpiredRows: async ({
        tenantId,
        versions,
      }: {
        tenantId: string;
        versions: readonly { key: string }[];
      }) => {
        deletes += 1;
        if (deletes === failingDelete) throw new Error("a text that says leaked");
        const keys = versions.map(({ key }) => key);
        tables[tenantId] = tables[tenantId]!.filter(({ key }) => !keys.includes(key));
      },
    },
  };
  const run = (...args: string[]) =>
    redactStoredErrorsOfProjects({
      task: "redact",
      args,
      signal: new AbortController().signal,
      log: (outcome) => outcomes.push(outcome),
      wait: async (ms) => void waits.push(ms),
      projects: {
        findOrganizationIds: async ({ projectIds }) =>
          projectIds.filter((id) => id in tables).map((id) => ({ id })),
      },
      redaction: {
        survey: (params) => surveyStoredErrors<Row>({ ...leftovers, ...params }),
        deleteExpired: (params) => deleteExpiredStoredErrors<Row>({ ...leftovers, ...params }),
        redact: (params) =>
          redactStoredErrorTexts<Row>({
            ...params,
            logKept: () => undefined,
            redact: (row) => ({ ...row, text: "redacted" }),
            findErasedTraceIds: async ({ traceIds }) => {
              lookups += 1;
              if (lookups <= failedLookups) {
                const error = new Error(`no answer for ${traceIds.join()}`);
                error.name = refusal;
                throw error;
              }
              return traceIds.filter((id) => erased.includes(id));
            },
            rows: {
              findTenantsWithSecretShapedErrors: () =>
                Promise.reject(new Error("lists every tenant")),
              findWeeks,
              findRowsWithSecretShapedErrors: findLeaked,
              rewriteErrorTexts: async ({ tenantId, row }) => {
                if (row.key === failing) throw new Error(`row ${row.key} says leaked`);
                if (row.isExpired) return "kept";
                tables[tenantId] = tables[tenantId]!.map((old) =>
                  old.key === row.key ? row : old,
                );
                return "written";
              },
              eraseRows: async ({ tenantId, rows }) => {
                const keys = rows.map(({ key }) => key);
                tables[tenantId] = tables[tenantId]!.filter(({ key }) => !keys.includes(key));
              },
            },
          }),
      },
    });
  const texts = (projectId: string) => tables[projectId]!.map(({ text }) => text);
  return { run, texts, outcomes, waits, reads: () => reads };
}

describe("redactStoredErrorsOfProjects", () => {
  /** @scenario "The stored-error task runs the cleanup again for the named projects only" */
  it("writes only with --apply, only the named project, and nothing the second time", async () => {
    const { run, texts, outcomes } = world();

    await run("project_a");
    expect(texts("project_a")).toEqual(["leaked", "leaked"]);
    await run("--apply", "project_a");
    await run("--apply", "project_a");

    expect(texts("project_a")).toEqual(["redacted", "redacted"]);
    expect(texts("project_b")).toEqual(["leaked"]);
    const outcome = { projectId: "project_a", rowsKept: 0, rowsDeleted: 0 };
    const none = { keyLikeRows: 0, rewritable: 0 };
    expect(outcomes).toMatchObject([
      { ...outcome, apply: false, rowsRewritten: 2, before: { keyLikeRows: 2, rewritable: 2 } },
      { ...outcome, apply: true, rowsRewritten: 2, before: { rewritable: 2 }, after: none },
      { ...outcome, apply: true, rowsRewritten: 0, before: none, after: none },
    ]);
    expect(outcomes[0]).not.toHaveProperty("after");
    expect(JSON.stringify(outcomes)).not.toMatch(/a1|a2|leaked/);
  });

  /** @scenario "The stored-error task deletes expired rows only when told to, for one project" */
  it("deletes only with --delete-expired, only the expired row of the named project", async () => {
    const { run, texts, outcomes } = world({ isExpired: true });

    await run("project_a");
    expect(texts("project_a")).toEqual(["leaked", "leaked"]);
    await run("--apply", "project_a");
    expect(texts("project_a")).toEqual(["leaked", "redacted"]);
    await run("--delete-expired", "project_a");

    expect(texts("project_a")).toEqual(["redacted"]);
    expect(texts("project_b")).toEqual(["leaked"]);
    expect(outcomes).toMatchObject([
      { deleteExpired: false, rowsDeleted: 0, before: { pastRetention: 1, deletable: 1 } },
      {
        apply: true,
        rowsRewritten: 1,
        rowsKept: 1,
        rowsDeleted: 0,
        after: { keyLikeRows: 1, pastRetention: 1, deletable: 1 },
      },
      {
        deleteExpired: true,
        rowsDeleted: 1,
        rowsRewritten: 0,
        before: { keyLikeRows: 1, deletable: 1 },
        after: { keyLikeRows: 0, pastRetention: 0, deletable: 0 },
      },
    ]);
  });

  /** @scenario "A failed delete of expired rows reports the rows already deleted" */
  it("counts the week it deleted and what is left when the next delete fails", async () => {
    const { run, texts, outcomes } = world({ failingDelete: 2 });

    await expect(run("--delete-expired", "project_a")).rejects.toThrow(/^Failed for project_a/);

    expect(texts("project_a")).toEqual(["leaked"]);
    expect(outcomes).toMatchObject([
      {
        rowsDeleted: 1,
        failure: "Error",
        before: { deletable: 2 },
        after: { keyLikeRows: 1, deletable: 1 },
      },
    ]);
    expect(JSON.stringify(outcomes)).not.toMatch(/a1|a2|leaked/);
  });

  /** @scenario "The stored-error task deletes expired rows only when told to, for one project" */
  it.each([
    [["--delete-expired"]],
    [["--delete-expired", "project_a", "project_b"]],
    [["--delete-expired", "--apply", "project_a"]],
  ])("refuses %j before it reads a row", async (args) => {
    const { run, reads, texts } = world({ isExpired: true });

    await expect(run(...args)).rejects.toThrow(/^Usage: redact/);
    expect(reads()).toBe(0);
    expect(texts("project_a")).toHaveLength(2);
  });

  /** @scenario "The stored-error task refuses to start without a project it knows" */
  it.each([[["--apply"]], [["--aply", "project_a"]], [["--apply", "project_a", "gone"]]])(
    "refuses %j before it reads a row",
    async (args) => {
      const { run, reads } = world();

      await expect(run(...args)).rejects.toThrow(/^(Usage: redact|Unknown project: gone)/);
      expect(reads()).toBe(0);
    },
  );

  /** @scenario "The stored-error task ends a failed project's erasure check and names no row" */
  it("deletes what it wrote of an erased trace, cleans the next project, and fails", async () => {
    const { run, texts, outcomes } = world({ failing: "a2", erased: ["trace_a1"] });

    await expect(run("--apply", "project_a", "project_b")).rejects.toThrow(
      /^Failed for project_a; see their lines$/,
    );

    expect(texts("project_a")).toEqual(["leaked"]);
    expect(texts("project_b")).toEqual(["redacted"]);
    expect(outcomes[0]).toMatchObject({ projectId: "project_a", failure: "Error" });
    expect(JSON.stringify(outcomes)).not.toMatch(/a1|a2|leaked/);
  });

  /** @scenario "The stored-error task tries an erasure check again until it runs" */
  it("deletes the erased trace's row once the lookup answers again", async () => {
    const { run, texts, outcomes, waits } = world({ failedLookups: 3, erased: ["trace_b1"] });

    await expect(run("--apply", "project_b")).rejects.toThrow(/^Failed for project_b/);

    expect(texts("project_b")).toEqual([]);
    expect(waits).toEqual([1_000, 5_000]);
    expect(outcomes[0]).not.toHaveProperty("uncheckedTraceIds");
  });

  /** @scenario "The stored-error task names the traces of an erasure check it could not run" */
  it.each(["Error", "UnknownTenantError"])(
    "names the traces when every try ends in %s",
    async (refusal) => {
      const { run, outcomes, waits } = world({ failedLookups: Infinity, refusal });

      await expect(run("--apply", "project_a")).rejects.toThrow(/^Failed for project_a/);

      expect(waits).toHaveLength(7);
      expect(outcomes).toMatchObject([
        { failure: "erasure_check_failed", uncheckedTraceIds: ["trace_a1", "trace_a2"] },
      ]);
    },
  );
});
