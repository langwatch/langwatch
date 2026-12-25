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
  lookupDown = false,
}: { failing?: string; erased?: string[]; lookupDown?: boolean } = {}) {
  const tables: Record<string, Row[]> = {
    project_a: [leaked("a1"), leaked("a2")],
    project_b: [leaked("b1")],
  };
  const outcomes: StoredErrorProjectOutcome[] = [];
  let reads = 0;
  const run = (...args: string[]) =>
    redactStoredErrorsOfProjects({
      task: "redact",
      args,
      signal: new AbortController().signal,
      log: (outcome) => outcomes.push(outcome),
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
              if (lookupDown) throw new Error(`no answer for ${traceIds.join()}`);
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
  return { run, texts, outcomes, reads: () => reads };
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
      /^Failed for project_a; run the task again$/,
    );

    expect(texts("project_a")).toEqual(["leaked"]);
    expect(texts("project_b")).toEqual(["redacted"]);
    expect(outcomes[0]).toMatchObject({ projectId: "project_a", failure: "Error" });
    expect(JSON.stringify(outcomes)).not.toMatch(/a1|a2|leaked/);
  });

  it("reports an erasure check it could not run, by its code only", async () => {
    const { run, outcomes } = world({ lookupDown: true });

    await expect(run("--apply", "project_b")).rejects.toThrow(/^Failed for project_b; run/);

    expect(outcomes).toMatchObject([{ failure: "erasure_check_failed" }]);
  });
});
