/** Spec: modules/evaluation/specs/evaluation-service.feature */
import { describe, expect, it } from "vitest";

import {
  redactStoredErrorsOfProjects,
  type StoredErrorProjectOutcome,
} from "../stored-error-project-redaction.ts";
import { redactStoredErrorTexts, type StoredErrorRow } from "../stored-error-redaction.ts";

type Row = StoredErrorRow & { text: string };

const leaked = (key: string): Row => ({ key, traceIds: [`trace_${key}`], text: "leaked" });

/** Two projects over the real sweep; a rewrite of the row `failing` throws, naming its key. */
function world({
  failing,
  erased = [],
  failedLookups = 0,
  refusal = "Error",
}: { failing?: string; erased?: string[]; failedLookups?: number; refusal?: string } = {}) {
  const tables: Record<string, Row[]> = {
    project_a: [leaked("a1"), leaked("a2")],
    project_b: [leaked("b1")],
  };
  const outcomes: StoredErrorProjectOutcome[] = [];
  let reads = 0;
  let lookups = 0;
  const waits: number[] = [];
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
              findWeeks: async ({ afterWeek }) => (afterWeek < 1 ? [1] : []),
              findRowsWithSecretShapedErrors: async ({ tenantId }) => {
                reads += 1;
                const rows = tables[tenantId]!.filter(({ text }) => text === "leaked");
                return { rows, nextKey: null };
              },
              rewriteErrorTexts: async ({ tenantId, row }) => {
                if (row.key === failing) throw new Error(`row ${row.key} says leaked`);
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
    const outcome = { projectId: "project_a", rowsKept: 0 };
    expect(outcomes).toEqual([
      { ...outcome, apply: false, rowsRewritten: 2 },
      { ...outcome, apply: true, rowsRewritten: 2 },
      { ...outcome, apply: true, rowsRewritten: 0 },
    ]);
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
