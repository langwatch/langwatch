import { stripVTControlCharacters } from "node:util";

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import {
  ExperimentsApiServiceError,
  ExperimentsApiService,
} from "@/client-sdk/services/experiments/experiments-api.service";
import type * as EvaluationsApiModule from "@/client-sdk/services/experiments/experiments-api.service";

const oraMocks = vi.hoisted(() => ({
  fail: vi.fn(),
}));

vi.mock("@/client-sdk/services/experiments/experiments-api.service", async (importOriginal) => {
  const actual = await importOriginal<typeof EvaluationsApiModule>();
  return {
    ...actual,
    ExperimentsApiService: vi.fn(),
  };
});

vi.mock("../../../utils/apiKey", () => ({
  resolveCredentials: vi.fn(async () => ({
    apiKey: "test-key",
    source: "env",
    endpoint: "https://app.langwatch.ai",
  })),
}));

vi.mock("ora", () => ({
  default: () => ({
    start: vi.fn().mockReturnThis(),
    succeed: vi.fn(),
    fail: oraMocks.fail,
    warn: vi.fn(),
    text: "",
  }),
}));

import { applyOutputContext, resolveOutputOptions } from "../../../utils/output";
import { evaluatorColumnHeaders, experimentResultsCommand, parseIndexList } from "../results";

class ProcessExitError extends Error {
  constructor(public code: number) {
    super(`process.exit(${code})`);
  }
}

const noop = () => {
  // suppress
};

const mockProcessExit = () => {
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new ProcessExitError(code as number);
  });
};

const sampleResults = {
  experimentId: "exp_1",
  runId: "run_1",
  projectId: "proj_1",
  progress: 3,
  total: 3,
  dataset: [
    { index: 0, entry: { input: "hello world" } },
    { index: 1, entry: { input: "broken row" }, error: "boom" },
    { index: 2, entry: { input: "passed but low score" } },
  ],
  evaluations: [
    { evaluator: "quality", index: 0, status: "processed", score: 0.9, passed: true },
    {
      evaluator: "quality",
      index: 2,
      status: "processed",
      score: 0.2,
      passed: false,
      details: "low score",
    },
    { evaluator: "safety", index: 0, status: "processed", score: 1.0, passed: true },
  ],
  timestamps: { createdAt: 0, updatedAt: 0 },
};

const wholeRun = ({ rows, evaluations }: { rows: number; evaluations: number }) => ({
  complete: true,
  dataset: { received: rows, expected: rows },
  evaluations: { received: evaluations, expected: evaluations },
});

/**
 * Comparison evaluator verdicts are keyed to row only, not (row, target).
 * They have no dataset entry to attach to. Test ensures they don't vanish.
 */
const comparisonResults = {
  experimentId: "exp_2",
  runId: "run_2",
  projectId: "proj_1",
  progress: 4,
  total: 4,
  dataset: [
    { index: 0, targetId: "target_a", entry: { input: "q1" } },
    { index: 0, targetId: "target_b", entry: { input: "q1" } },
    { index: 1, targetId: "target_a", entry: { input: "q2" } },
    { index: 1, targetId: "target_b", entry: { input: "q2" } },
  ],
  evaluations: [
    {
      evaluator: "quality",
      targetId: "target_a",
      index: 0,
      status: "processed",
      score: 0.9,
      passed: true,
    },
    {
      evaluator: "quality",
      targetId: "target_b",
      index: 0,
      status: "processed",
      score: 0.4,
      passed: true,
    },
    // Keyed to the comparison, not to a target — no dataset row matches this.
    {
      evaluator: "target_comparison",
      targetId: "target_comparison",
      index: 0,
      status: "processed",
      score: 1,
      label: "target_a",
      details: "A was clearer.",
    },
    {
      evaluator: "target_comparison",
      targetId: "target_comparison",
      index: 1,
      status: "processed",
      score: 1,
      label: "target_b",
      details: "B was more accurate.",
    },
  ],
  timestamps: { createdAt: 0, updatedAt: 0 },
};

describe("experimentResultsCommand()", () => {
  let mockGetRunResults: ReturnType<typeof vi.fn>;
  let mockListRuns: ReturnType<typeof vi.fn>;
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetRunResults = vi.fn();
    // Default: one run exists, so the slug-first command resolves it as latest.
    mockListRuns = vi.fn().mockResolvedValue({
      runs: [{ runId: "run_1" }, { runId: "older_run" }],
    });
    vi.mocked(ExperimentsApiService).mockImplementation(function () {
      return {
        startRun: vi.fn(),
        getRunStatus: vi.fn(),
        getRunResults: mockGetRunResults,
        listRuns: mockListRuns,
      } as unknown as ExperimentsApiService;
    });
    logSpy = vi.spyOn(console, "log").mockImplementation(noop);
    vi.spyOn(console, "error").mockImplementation(noop);
    mockProcessExit();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("given an experiment slug", () => {
    describe("when no run id is given", () => {
      /** @scenario "User views the latest run of an experiment as a table" */
      it("resolves the latest run and fetches its results", async () => {
        mockGetRunResults.mockResolvedValue(sampleResults);
        await experimentResultsCommand({ experimentSlug: "doc-qa" });
        expect(mockListRuns).toHaveBeenCalledWith({
          experimentSlug: "doc-qa",
          pageSize: 1,
        });
        expect(mockGetRunResults).toHaveBeenCalledWith({
          runId: "run_1",
          experimentSlug: "doc-qa",
        });
      });
    });

    describe("when --run-id pins a specific run", () => {
      /** @scenario "User pins a specific run by id" */
      it("uses that run id and does not look up the latest", async () => {
        mockGetRunResults.mockResolvedValue(sampleResults);
        await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { runId: "pinned_run" },
        });
        expect(mockListRuns).not.toHaveBeenCalled();
        expect(mockGetRunResults).toHaveBeenCalledWith({
          runId: "pinned_run",
          experimentSlug: "doc-qa",
        });
      });
    });

    describe("when no runs exist for the experiment", () => {
      /** @scenario "User requests an experiment with no runs" */
      it("exits with code 1", async () => {
        mockListRuns.mockResolvedValue({ runs: [] });
        await expect(experimentResultsCommand({ experimentSlug: "doc-qa" })).rejects.toMatchObject({
          code: 1,
        });
        expect(mockGetRunResults).not.toHaveBeenCalled();
      });
    });

    describe("when format is json", () => {
      /** @scenario "User pipes the full payload as JSON" */
      it("applies filters and dumps the matching payload to stdout", async () => {
        mockGetRunResults.mockResolvedValue(sampleResults);
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { filter: "failed", limit: "1" },
        });
        const payload = result?.data as {
          dataset: { entry: { input: string } }[];
          evaluations: unknown[];
          meta: Record<string, unknown>;
        };
        // `--limit 1` shortens the printed table. Both failing rows are still
        // in the answer, and `meta` says so, so a caller doing arithmetic on
        // the payload divides by the real number of rows.
        expect(payload.dataset).toHaveLength(2);
        expect(payload.dataset[0]!.entry.input).toBe("broken row");
        expect(payload.meta).toMatchObject({
          totalMatching: 2,
          returned: 2,
          tableLimit: 1,
          tableTruncated: true,
          filter: "failed",
        });
      });
    });

    describe("when the row limit is smaller than the run", () => {
      /** @scenario "The row limit shortens the table and never the answer" */
      it("keeps every row in the answer while the table shows the limit", async () => {
        const big = {
          ...sampleResults,
          dataset: Array.from({ length: 50 }, (_, i) => ({
            index: i,
            entry: { input: `row ${i}` },
          })),
          evaluations: [],
        };
        mockGetRunResults.mockResolvedValue(big);

        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { limit: "5" },
        });
        const payload = result?.data as {
          dataset: unknown[];
          meta: Record<string, unknown>;
        };

        expect(payload.dataset).toHaveLength(50);
        expect(payload.meta).toMatchObject({
          totalMatching: 50,
          returned: 50,
          tableLimit: 5,
          tableTruncated: true,
        });

        result?.table();
        const printed = logSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("\n");
        expect(printed).toContain("Showing 5 of 50");
      });
    });

    describe("when filter is failed", () => {
      /** @scenario "User filters the table to only failed rows" */
      it("prints only failing rows", async () => {
        mockGetRunResults.mockResolvedValue(sampleResults);
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { filter: "failed" },
        });
        result?.table();
        // Strip ANSI colour codes: whether chalk colours here depends on the
        // environment (vitest propagates FORCE_COLOR from a colour terminal),
        // and `\b1\b` never matches when the digit sits inside an escape code.
        const printed = stripVTControlCharacters(
          logSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("\n"),
        );
        expect(printed).toMatch(/\b1\b/);
        expect(printed).toMatch(/\b2\b/);
        expect(printed).not.toContain("hello world");
      });
    });

    describe("when an evaluator name is provided", () => {
      /** @scenario "User narrows the table to a specific evaluator" */
      it("narrows the column set to that evaluator", async () => {
        mockGetRunResults.mockResolvedValue(sampleResults);
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { evaluator: "quality" },
        });
        result?.table();
        const printed = logSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("\n");
        expect(printed).toContain("quality");
        const headerLine =
          logSpy.mock.calls
            .map((c: unknown[]) => String(c[0]))
            .find((line: string) => line.includes("Target")) ?? "";
        expect(headerLine).not.toContain("safety");
      });
    });

    describe("when the row count exceeds the limit", () => {
      it("truncates output and prints a hint", async () => {
        const big = {
          ...sampleResults,
          dataset: Array.from({ length: 50 }, (_, i) => ({
            index: i,
            entry: { input: `row ${i}` },
          })),
          evaluations: [],
        };
        mockGetRunResults.mockResolvedValue(big);
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { limit: "5" },
        });
        result?.table();
        const printed = logSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("\n");
        expect(printed).toContain("Showing 5 of 50");
      });
    });
  });

  describe("given a run still in progress", () => {
    describe("when invoked in table mode", () => {
      /** @scenario "User views a run that is still running" */
      it("prints a partial-results banner", async () => {
        mockGetRunResults.mockResolvedValue({
          ...sampleResults,
          timestamps: {
            createdAt: Date.now(),
            updatedAt: Date.now(),
            finishedAt: null,
            stoppedAt: null,
          },
        });
        const result = await experimentResultsCommand({ experimentSlug: "doc-qa" });
        result?.table();
        const printed = logSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("\n");
        expect(printed).toContain("Run status: running");
        expect(printed).toContain("partial results");
      });
    });

    describe("when format is json", () => {
      it("omits the banner so the payload stays machine-readable", async () => {
        mockGetRunResults.mockResolvedValue({
          ...sampleResults,
          timestamps: {
            createdAt: Date.now(),
            updatedAt: Date.now(),
            finishedAt: null,
            stoppedAt: null,
          },
        });
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
        });
        expect(JSON.stringify(result?.data)).not.toContain("Run status:");
      });
    });
  });

  describe("given a non-terminal run with zero rows", () => {
    describe("when the run was interrupted", () => {
      it("does not tell the user to wait for more rows", async () => {
        mockGetRunResults.mockResolvedValue({
          ...sampleResults,
          dataset: [],
          evaluations: [],
          timestamps: {
            createdAt: Date.now() - 60 * 60 * 1000,
            updatedAt: Date.now() - 30 * 60 * 1000,
            finishedAt: null,
            stoppedAt: null,
          },
        });
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { runId: "interrupted" },
        });
        result?.table();
        const printed = logSpy.mock.calls.map((c: unknown[]) => String(c[0])).join("\n");
        expect(printed).toContain("interrupted");
        expect(printed).not.toContain("No rows matched the filter");
        expect(printed).not.toContain("still in progress");
      });
    });
  });

  describe("given a run with a Comparison evaluator", () => {
    describe("when the results are returned", () => {
      let result: Awaited<ReturnType<typeof experimentResultsCommand>>;

      beforeEach(async () => {
        mockGetRunResults.mockResolvedValue(comparisonResults);
        result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
        });
      });

      /** @scenario "A comparison verdict reaches the CLI even though it belongs to no single target" */
      it("keeps the verdicts that belong to no single target", () => {
        const evaluations = (result as any).data.evaluations;
        const verdicts = evaluations.filter((e: any) => e.evaluator === "target_comparison");
        expect(verdicts).toHaveLength(2);
        expect(verdicts.map((v: any) => v.label)).toEqual(["target_a", "target_b"]);
        // The judge's reasoning is the reason to reach for this at all.
        expect(verdicts[0].details).toBe("A was clearer.");
      });

      it("still reports every target-scoped evaluation", () => {
        // The comparison must be additive — a fix that surfaced verdicts by
        // displacing the per-target scores would trade one gap for another.
        const evaluations = (result as any).data.evaluations;
        expect(evaluations.filter((e: any) => e.evaluator === "quality")).toHaveLength(2);
      });
    });

    describe("when --filter failed drops some rows", () => {
      /** @scenario "Comparison verdicts follow the rows that survive filtering" */
      it("reports verdicts only for the rows that failed", async () => {
        // Row 1 fails, row 0 passes, so only row 1 survives the filter and
        // only its verdict should be described.
        mockGetRunResults.mockResolvedValue({
          ...comparisonResults,
          evaluations: [
            ...comparisonResults.evaluations,
            {
              evaluator: "quality",
              targetId: "target_a",
              index: 1,
              status: "processed",
              score: 0.1,
              passed: false,
            },
          ],
        });

        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { filter: "failed" },
        });

        const evaluations = (result as any).data.evaluations;
        const verdicts = evaluations.filter((e: any) => e.evaluator === "target_comparison");
        expect(verdicts.map((v: any) => v.index)).toEqual([1]);
      });
    });

    describe("when the row limit is smaller than the run", () => {
      /** @scenario "The row limit shortens the table and never the answer" */
      it("keeps every verdict, because the limit only shortens the table", async () => {
        mockGetRunResults.mockResolvedValue(comparisonResults);

        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { limit: "2" },
        });

        const evaluations = (result as any).data.evaluations;
        const verdicts = evaluations.filter((e: any) => e.evaluator === "target_comparison");
        // Both judged rows are in the answer, not only the two rows the table
        // would have printed.
        expect(verdicts.map((v: any) => v.index).toSorted()).toEqual([0, 1]);
      });
    });

    describe("when --evaluator names a different evaluator", () => {
      /** @scenario "Narrowing to one evaluator excludes the comparison" */
      it("excludes the comparison", async () => {
        mockGetRunResults.mockResolvedValue(comparisonResults);

        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { evaluator: "quality" },
        });

        const evaluations = (result as any).data.evaluations;
        expect(evaluations.some((e: any) => e.evaluator === "target_comparison")).toBe(false);
      });
    });
  });

  describe("given row indices to keep or drop", () => {
    type IndexPayload = {
      dataset: { index: number; datasetRow: number; targetId?: string }[];
      evaluations: {
        index: number;
        datasetRow: number;
        evaluator: string;
        details?: string;
        targetId?: string;
      }[];
      meta: Record<string, unknown>;
    };

    describe("when --exclude-index follows --filter failed", () => {
      /** @scenario "User drops chosen rows by index" */
      it("drops those rows and their evaluations from the answer", async () => {
        mockGetRunResults.mockResolvedValue(sampleResults);
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { filter: "failed", excludeIndex: "1" },
        });
        const payload = result?.data as IndexPayload;
        expect(payload.dataset.map((row) => row.index)).toEqual([2]);
        expect(payload.evaluations).toEqual([
          expect.objectContaining({ index: 2, evaluator: "quality", details: "low score" }),
        ]);
        expect(payload.meta).toMatchObject({ totalMatching: 1, excludeIndex: [1], index: null });
      });
    });

    describe("when --evaluator narrows the columns as well", () => {
      /** @scenario "User drops chosen rows by index" */
      it("matches the row index, not the row's position in the answer", async () => {
        mockGetRunResults.mockResolvedValue(sampleResults);
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { evaluator: "quality", excludeIndex: "0" },
        });
        const payload = result?.data as IndexPayload;
        expect(payload.dataset.map((row) => row.index)).toEqual([1, 2]);
        expect(payload.evaluations.map((e) => e.index)).toEqual([2]);
      });
    });

    describe("when --index keeps chosen rows", () => {
      /** @scenario "User keeps only chosen rows by index" */
      it("returns only those rows and their evaluations", async () => {
        mockGetRunResults.mockResolvedValue(sampleResults);
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { index: "0, 2" },
        });
        const payload = result?.data as IndexPayload;
        expect(payload.dataset.map((row) => row.index)).toEqual([0, 2]);
        expect(payload.evaluations.map((e) => e.index).toSorted((a, b) => a - b)).toEqual([
          0, 0, 2,
        ]);
        expect(payload.meta).toMatchObject({ index: [0, 2], excludeIndex: null, missingIndex: [] });
      });

      /** @scenario "User keeps only chosen rows by index" */
      it("lists the named rows the run holds no entry for", async () => {
        mockGetRunResults.mockResolvedValue(sampleResults);
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { index: "0,9" },
        });
        const payload = result?.data as IndexPayload;
        expect(payload.dataset.map((row) => row.index)).toEqual([0]);
        expect(payload.meta).toMatchObject({ index: [0, 9], missingIndex: [9] });
        expect(console.error).toHaveBeenCalledWith(expect.stringContaining("dataset rows 9"));
      });

      /** @scenario "User keeps only chosen rows by index" */
      it("lists a row one target of the run has no entry for", async () => {
        mockGetRunResults.mockResolvedValue({
          ...comparisonResults,
          dataset: comparisonResults.dataset.filter(
            (row) => !(row.index === 1 && row.targetId === "target_b"),
          ),
        });
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { index: "0,1" },
        });
        const payload = result?.data as IndexPayload;
        expect(payload.meta).toMatchObject({ missingIndex: [1] });
      });

      /** @scenario "User keeps only chosen rows by index" */
      it("lists a row one repetition has no entry for", async () => {
        mockGetRunResults.mockResolvedValue({
          ...sampleResults,
          repeat: 2,
          dataset: [{ index: 0, entry: { input: "q" } }],
          evaluations: [],
        });
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { index: "0" },
        });
        const payload = result?.data as IndexPayload;
        expect(payload.meta).toMatchObject({ missingIndex: [0] });
      });

      /** @scenario "User keeps only chosen rows by index" */
      it("never lists a row the run holds that --exclude-index dropped", async () => {
        mockGetRunResults.mockResolvedValue(sampleResults);
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { index: "0,2", excludeIndex: "2" },
        });
        const payload = result?.data as IndexPayload;
        expect(payload.dataset.map((row) => row.index)).toEqual([0]);
        expect(payload.meta).toMatchObject({ missingIndex: [] });
      });
    });

    describe("when --index names rows a recorded target may hold no entry for", () => {
      const recorded = (...ids: string[]) => ids.map((id) => ({ id, name: id, type: "custom" }));
      const missingIndexOf = async ({
        results,
        options,
      }: {
        results: object;
        options: { index: string; target?: string };
      }) => {
        mockGetRunResults.mockResolvedValue(results);
        const result = await experimentResultsCommand({ experimentSlug: "doc-qa", options });
        const payload = result?.data as IndexPayload;
        return payload.meta.missingIndex;
      };

      /** @scenario "A target that stored no entry leaves every named row missing" */
      it("lists every named row for a --target that stored no entry", async () => {
        const missingIndex = await missingIndexOf({
          results: {
            ...comparisonResults,
            targets: recorded("target_a", "target_b", "target_c"),
            completeness: wholeRun({ rows: 4, evaluations: 4 }),
          },
          options: { target: "target_c", index: "0" },
        });
        expect(missingIndex).toEqual([0]);
        expect(console.error).toHaveBeenCalledWith(expect.stringContaining("dataset rows 0"));
      });

      /** @scenario "A target that stored no entry leaves every named row missing" */
      it("lists every named row on an unscoped read when a recorded target stored no entry", async () => {
        const missingIndex = await missingIndexOf({
          results: {
            ...comparisonResults,
            targets: recorded("target_a", "target_b", "target_c"),
          },
          options: { index: "0,1" },
        });
        expect(missingIndex).toEqual([0, 1]);
      });

      /** @scenario "A target that stored no entry leaves every named row missing" */
      it.each([
        ["no recorded target", null],
        ["a recorded target", recorded("target_a")],
      ])("lists every named row of a run with no entries and %s", async (_, targets) => {
        const missingIndex = await missingIndexOf({
          results: { ...comparisonResults, targets, dataset: [], evaluations: [] },
          options: { index: "0,1" },
        });
        expect(missingIndex).toEqual([0, 1]);
      });

      /** @scenario "A target that stored no entry leaves every named row missing" */
      it("lists the rows of a target with no entry whose metric shares its name", async () => {
        const missingIndex = await missingIndexOf({
          results: {
            ...comparisonResults,
            targets: recorded("target_a", "target_b", "target_c"),
            evaluations: [
              { evaluator: "target_c", targetId: "target_c", index: 0, status: "processed" },
            ],
          },
          options: { index: "0" },
        });
        expect(missingIndex).toEqual([0]);
      });

      /** @scenario "A target that stored no entry leaves every named row missing" */
      it("lists a row that failed before a target that then stored nothing", async () => {
        const missingIndex = await missingIndexOf({
          results: {
            ...sampleResults,
            targets: recorded("target_c"),
            dataset: [{ index: 0, entry: { input: "q1" }, error: "boom" }],
            evaluations: [],
          },
          options: { index: "0" },
        });
        expect(missingIndex).toEqual([0]);
      });

      /** @scenario "Recorded targets that never store entries are not gaps" */
      it("owes no entry to a recorded comparison column", async () => {
        const missingIndex = await missingIndexOf({
          results: {
            ...comparisonResults,
            targets: [
              ...recorded("target_a", "target_b"),
              { id: "target_comparison", name: "Judge", type: "evaluator" },
            ],
          },
          options: { index: "0,1" },
        });
        expect(missingIndex).toEqual([]);
      });

      /** @scenario "Recorded targets that never store entries are not gaps" */
      it("owes no per-target entry when the run stored its rows without a target", async () => {
        const missingIndex = await missingIndexOf({
          results: {
            ...sampleResults,
            targets: recorded("target_a"),
            evaluations: sampleResults.evaluations.map((e) => ({ ...e, targetId: "target_a" })),
          },
          options: { index: "0,9" },
        });
        expect(missingIndex).toEqual([9]);
      });

      /** @scenario "Recorded targets that never store entries are not gaps" */
      it("lists only the row that failed before it reached its target", async () => {
        const missingIndex = await missingIndexOf({
          results: {
            ...comparisonResults,
            targets: recorded("target_a"),
            dataset: [
              { index: 0, targetId: "target_a", entry: { input: "q1" } },
              { index: 1, entry: { input: "q2" }, error: "boom" },
            ],
            evaluations: [],
          },
          options: { index: "0,1" },
        });
        expect(missingIndex).toEqual([1]);
      });
    });

    describe("when a dropped row carries a comparison verdict", () => {
      /** @scenario "User drops chosen rows by index" */
      it("drops every target of that row and its verdict", async () => {
        mockGetRunResults.mockResolvedValue(comparisonResults);
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { excludeIndex: "0" },
        });
        const payload = result?.data as IndexPayload;
        expect(payload.dataset.map((row) => row.index)).toEqual([1, 1]);
        expect(payload.evaluations.every((e) => e.index === 1)).toBe(true);
        expect(payload.evaluations).toContainEqual(
          expect.objectContaining({
            evaluator: "target_comparison",
            index: 1,
            label: "target_b",
            details: "B was more accurate.",
          }),
        );
      });
    });

    describe("when the table would be empty", () => {
      /** @scenario "User keeps only chosen rows by index" */
      it("says no rows matched", async () => {
        mockGetRunResults.mockResolvedValue(sampleResults);
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { index: "9" },
        });
        result?.table?.();
        const printed = logSpy.mock.calls.map((call: unknown[]) => String(call[0])).join("\n");
        expect(printed).toContain("No rows matched the filter.");
      });
    });

    describe("when --target names one target of a comparison run", () => {
      /** @scenario "User keeps only one target of a run that compares several" */
      it("keeps only that target's entries and evaluations", async () => {
        mockGetRunResults.mockResolvedValue(comparisonResults);
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { target: "target_b" },
        });
        const payload = result?.data as IndexPayload;
        expect(payload.dataset.map((row) => [row.index, row.targetId])).toEqual([
          [0, "target_b"],
          [1, "target_b"],
        ]);
        expect(payload.evaluations.map((e) => [e.index, e.targetId])).toEqual([[0, "target_b"]]);
        expect(payload.meta).toMatchObject({ target: "target_b", totalMatching: 2 });
      });

      /** @scenario "User keeps only one target of a run that compares several" */
      it("judges failures by that target's verdicts", async () => {
        mockGetRunResults.mockResolvedValue({
          ...comparisonResults,
          evaluations: comparisonResults.evaluations.map((e) =>
            e.targetId === "target_a" ? { ...e, passed: false } : e,
          ),
        });
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { filter: "failed", target: "target_b" },
        });
        const payload = result?.data as IndexPayload;
        expect(payload.dataset).toEqual([]);
      });

      /** @scenario "A target the run does not hold is refused" */
      it("refuses a target no dataset entry carries and names the run's targets", async () => {
        mockGetRunResults.mockResolvedValue({
          ...comparisonResults,
          completeness: wholeRun({ rows: 4, evaluations: 4 }),
        });
        await applyOutputContext(resolveOutputOptions({ output: "json" }, {}));
        await expect(
          experimentResultsCommand({
            experimentSlug: "doc-qa",
            options: { filter: "failed", target: "target_c" },
          }),
        ).rejects.toMatchObject({ code: 1 });
        await applyOutputContext(resolveOutputOptions({}, {}));
        const printed = logSpy.mock.calls.map((call: unknown[]) => String(call[0])).join("\n");
        const { error } = JSON.parse(printed) as { error: { code: string; message: string } };
        expect(error.code).toBe("validation_error");
        expect(error.message).toContain('"target_a", "target_b"');
      });

      /** @scenario "A target the run does not hold is refused" */
      it("accepts a target the run recorded that has no dataset entry", async () => {
        mockGetRunResults.mockResolvedValue({
          ...comparisonResults,
          targets: [{ id: "target_c", name: "always throws" }],
          completeness: wholeRun({ rows: 4, evaluations: 4 }),
        });
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { target: "target_c" },
        });
        const payload = result?.data as IndexPayload;
        expect(payload.dataset).toEqual([]);
        expect(payload.meta).toMatchObject({ target: "target_c" });
      });

      /** @scenario "A target the run does not hold is refused" */
      it("answers a partial read whose target has no rows stored yet", async () => {
        mockGetRunResults.mockResolvedValue({
          ...comparisonResults,
          completeness: { ...wholeRun({ rows: 4, evaluations: 4 }), complete: false },
        });
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { target: "target_c" },
        });
        const payload = result?.data as IndexPayload;
        expect(payload.dataset).toEqual([]);
        expect(payload.meta).toMatchObject({ complete: false, target: "target_c" });
      });

      /** @scenario "User keeps only one target of a run that compares several" */
      it("refuses an empty target before reading the run", async () => {
        await expect(
          experimentResultsCommand({
            experimentSlug: "doc-qa",
            options: { runId: "run_1", target: "  " },
          }),
        ).rejects.toMatchObject({ code: 1 });
        expect(mockGetRunResults).not.toHaveBeenCalled();
      });
    });

    describe("when an index is not a non-negative integer", () => {
      const invalidLists = ["1,x", "-1", "1.5", "1,,2", "", "9".repeat(400)];

      /** @scenario "Row indices that are not non-negative integers are refused" */
      it.each(invalidLists)("refuses %j before reading the run", async (value) => {
        await expect(
          experimentResultsCommand({
            experimentSlug: "doc-qa",
            options: { runId: "run_1", excludeIndex: value },
          }),
        ).rejects.toMatchObject({ code: 1 });
        expect(mockGetRunResults).not.toHaveBeenCalled();
      });

      /** @scenario "Row indices that are not non-negative integers are refused" */
      it("answers a validation error code in JSON mode", async () => {
        await applyOutputContext(resolveOutputOptions({ output: "json" }, {}));
        await expect(
          experimentResultsCommand({
            experimentSlug: "doc-qa",
            options: { runId: "run_1", excludeIndex: "1,x" },
          }),
        ).rejects.toMatchObject({ code: 1 });
        await applyOutputContext(resolveOutputOptions({}, {}));
        const printed = logSpy.mock.calls.map((call: unknown[]) => String(call[0])).join("\n");
        const { error } = JSON.parse(printed) as { error: { code: string } };
        expect(error.code).toBe("validation_error");
        expect(mockGetRunResults).not.toHaveBeenCalled();
      });

      it.each(invalidLists)("reports %j as a validation error", (value) => {
        expect(() => parseIndexList({ value, flag: "--exclude-index" })).toThrow(
          expect.objectContaining({ code: "validation_error" }),
        );
      });
    });

    describe("when the run repeated every dataset row", () => {
      /** @scenario "User drops chosen rows by index" */
      it("matches the dataset row, so every repetition of it goes", async () => {
        mockGetRunResults.mockResolvedValue({ ...sampleResults, repeat: 2 });
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { excludeIndex: "0" },
        });
        const payload = result?.data as IndexPayload;
        expect(payload.dataset.map((row) => row.index)).toEqual([2]);
        expect(payload.evaluations.map((e) => e.index)).toEqual([2]);
      });

      /** @scenario "User drops chosen rows by index" */
      it("carries the row's trace id beside each verdict", async () => {
        const [first, second, third] = sampleResults.dataset;
        mockGetRunResults.mockResolvedValue({
          ...sampleResults,
          dataset: [first, second, { ...third, traceId: "trace-of-row-2" }],
        });
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { filter: "failed" },
        });
        const payload = result?.data as IndexPayload;
        expect(payload.evaluations).toEqual([
          expect.objectContaining({
            datasetRow: 2,
            traceId: "trace-of-row-2",
            details: "low score",
          }),
        ]);
      });

      /** @scenario "User drops chosen rows by index" */
      it("carries the dataset row beside each run index, in the answer and the table", async () => {
        mockGetRunResults.mockResolvedValue({ ...sampleResults, repeat: 2 });
        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { filter: "failed" },
        });
        const payload = result?.data as IndexPayload;
        expect(payload.dataset.map((row) => [row.index, row.datasetRow])).toEqual([
          [1, 0],
          [2, 1],
        ]);
        expect(payload.evaluations.map((e) => [e.index, e.datasetRow])).toEqual([[2, 1]]);

        result?.table?.();
        const printed = logSpy.mock.calls.map((call: unknown[]) => String(call[0])).join("\n");
        expect(printed).toMatch(/#\s+Row\s+Target/);
      });
    });
  });

  describe("given the results fetch fails", () => {
    describe("when the run is missing", () => {
      it("exits with code 1", async () => {
        mockGetRunResults.mockRejectedValue(
          new ExperimentsApiServiceError("Run not found", "get run results"),
        );
        await expect(
          experimentResultsCommand({
            experimentSlug: "doc-qa",
            options: { runId: "missing" },
          }),
        ).rejects.toMatchObject({ code: 1 });
        expect(oraMocks.fail).toHaveBeenCalledWith(expect.stringContaining("Run not found"));
      });
    });
  });

  describe("given a run whose results are still being stored", () => {
    const partial = {
      ...sampleResults,
      timestamps: { createdAt: 0, updatedAt: 0, finishedAt: 5 },
      completeness: {
        complete: false,
        dataset: { received: 3, expected: 40 },
        evaluations: { received: 3, expected: 480 },
      },
    };
    const whole = {
      ...partial,
      completeness: {
        complete: true,
        dataset: { received: 40, expected: 40 },
        evaluations: { received: 480, expected: 480 },
      },
    };
    let errorSpy: ReturnType<typeof vi.spyOn>;
    const stderr = () =>
      errorSpy.mock.calls
        .map((call: unknown[]) => stripVTControlCharacters(String(call[0])))
        .join("\n");

    beforeEach(() => {
      process.exitCode = undefined;
      errorSpy = vi.spyOn(console, "error").mockImplementation(noop);
    });

    afterEach(() => {
      process.exitCode = undefined;
    });

    describe("when the answer is read as JSON", () => {
      /** @scenario "A JSON answer that is not whole says so" */
      it("carries the counts, marks the answer partial and warns on stderr", async () => {
        mockGetRunResults.mockResolvedValue(partial);

        const result = await experimentResultsCommand({ experimentSlug: "doc-qa" });

        const payload = result?.data as {
          completeness: unknown;
          meta: Record<string, unknown>;
        };
        expect(payload.completeness).toEqual(partial.completeness);
        expect(payload.meta.complete).toBe(false);
        expect(stderr()).toContain("Partial results: 3 of 40 rows and 3 of 480 evaluations");
        expect(process.exitCode).toBeUndefined();
      });
    });

    describe("when complete results are required", () => {
      /** @scenario "Requiring complete results fails on a partial answer" */
      it("sets exit status 2 and names what is missing", async () => {
        mockGetRunResults.mockResolvedValue(partial);

        await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { requireComplete: true },
        });

        expect(process.exitCode).toBe(2);
        expect(stderr()).toContain("3 of 480 evaluations");
      });
    });

    describe("when the caller waits and the run becomes whole", () => {
      /** @scenario "Waiting returns the whole run once it is stored" */
      it("reads again until complete and exits clean", async () => {
        mockGetRunResults
          .mockResolvedValueOnce(partial)
          .mockResolvedValueOnce(partial)
          .mockResolvedValue(whole);

        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { wait: "60", pollMs: 1 },
        });

        expect(mockGetRunResults).toHaveBeenCalledTimes(3);
        expect(result).toMatchObject({ data: { meta: { complete: true } } });
        expect(stderr()).not.toContain("Partial results");
        expect(process.exitCode).toBeUndefined();
      });
    });

    describe("when the caller waits for a run the platform does not hold yet", () => {
      const notFound = () =>
        new ExperimentsApiServiceError("Run not found: run_1", "get run results", {
          name: "LangWatchHandledError",
          code: "run_not_found",
          httpStatus: 404,
        });

      /** @scenario "Waiting holds on while the run is not stored yet" */
      it("reads again instead of failing, and answers once the run is whole", async () => {
        mockGetRunResults
          .mockRejectedValueOnce(notFound())
          .mockRejectedValueOnce(notFound())
          .mockResolvedValueOnce(partial)
          .mockResolvedValue(whole);

        const result = await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { wait: "60", pollMs: 1 },
        });

        expect(mockGetRunResults).toHaveBeenCalledTimes(4);
        expect(result).toMatchObject({ data: { meta: { complete: true } } });
        expect(process.exitCode).toBeUndefined();
      });

      /** @scenario "Waiting reports a run that never appears" */
      it("fails with the missing run once the wait is over", async () => {
        mockGetRunResults.mockRejectedValue(notFound());

        await expect(
          experimentResultsCommand({
            experimentSlug: "doc-qa",
            options: { wait: "0.02", pollMs: 5 },
          }),
        ).rejects.toThrow("process.exit(1)");
        expect(mockGetRunResults.mock.calls.length).toBeGreaterThan(1);
      });

      it("fails at once on any other error", async () => {
        mockGetRunResults.mockRejectedValue(
          new ExperimentsApiServiceError("Forbidden", "get run results", {
            response: { status: 403 },
          }),
        );

        await expect(
          experimentResultsCommand({
            experimentSlug: "doc-qa",
            options: { wait: "60", pollMs: 1 },
          }),
        ).rejects.toThrow("process.exit(1)");
        expect(mockGetRunResults).toHaveBeenCalledTimes(1);
      });
    });

    describe("when the caller waits and the run stays partial", () => {
      /** @scenario "Waiting gives up when the run stays partial" */
      it("sets exit status 2 once the wait is over", async () => {
        mockGetRunResults.mockResolvedValue(partial);

        await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { wait: "0.02", pollMs: 5 },
        });

        expect(process.exitCode).toBe(2);
        expect(stderr()).toContain("Partial results");
      });
    });

    describe("when every reported result is stored", () => {
      /** @scenario "A whole answer raises no warning" */
      it("prints no partial warning and exits clean", async () => {
        mockGetRunResults.mockResolvedValue(whole);

        await experimentResultsCommand({
          experimentSlug: "doc-qa",
          options: { requireComplete: true },
        });

        expect(stderr()).not.toContain("Partial results");
        expect(process.exitCode).toBeUndefined();
      });
    });

    describe("when the server predates the completeness count", () => {
      it("derives a partial answer from a run with no finish marker", async () => {
        mockGetRunResults.mockResolvedValue({
          ...sampleResults,
          timestamps: { createdAt: 0, updatedAt: Date.now() },
        });

        const result = await experimentResultsCommand({ experimentSlug: "doc-qa" });

        expect(result).toMatchObject({
          data: {
            completeness: {
              complete: false,
              dataset: { received: 3, expected: null },
              evaluations: { received: 3, expected: null },
            },
          },
        });
        expect(stderr()).toContain("Partial results: 3 rows and 3 evaluations");
      });
    });
  });
});

/**
 * A run where the ONLY failure is the comparison itself. Every target
 * produced output and every per-target evaluation passed; the comparison
 * errored. `--filter failed` has to be able to show that row.
 */
const comparisonFailedResults = {
  experimentId: "exp_3",
  runId: "run_3",
  projectId: "proj_1",
  progress: 2,
  total: 2,
  dataset: [
    { index: 0, targetId: "target_a", entry: { input: "q1" } },
    { index: 0, targetId: "target_b", entry: { input: "q1" } },
  ],
  evaluations: [
    {
      evaluator: "quality",
      targetId: "target_a",
      index: 0,
      status: "processed",
      score: 0.9,
      passed: true,
    },
    {
      evaluator: "quality",
      targetId: "target_b",
      index: 0,
      status: "processed",
      score: 0.8,
      passed: true,
    },
    // Row-independent, and the only thing that went wrong.
    {
      evaluator: "target_comparison",
      targetId: "target_comparison",
      index: 0,
      status: "error",
      details: "judge timed out",
    },
  ],
  timestamps: { createdAt: 0, updatedAt: 0 },
};

describe("experimentResultsCommand() — failures the row join cannot see", () => {
  let mockGetRunResults2: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetRunResults2 = vi.fn().mockResolvedValue(comparisonFailedResults);
    vi.mocked(ExperimentsApiService).mockImplementation(function () {
      return {
        startRun: vi.fn(),
        getRunStatus: vi.fn(),
        getRunResults: mockGetRunResults2,
        listRuns: vi.fn().mockResolvedValue({ runs: [{ runId: "run_3" }] }),
      } as unknown as ExperimentsApiService;
    });
    vi.spyOn(console, "log").mockImplementation(noop);
    vi.spyOn(console, "error").mockImplementation(noop);
    mockProcessExit();
  });

  describe("given only the comparison failed", () => {
    /** @scenario "A row whose only failure is the comparison is still a failed row" */
    it("still surfaces the row under --filter failed", async () => {
      // The failure filter walks the dataset join, and a comparison verdict
      // has no dataset entry to hang off — so a row that failed ONLY on the
      // comparison was silently filtered out. That is the evaluator this
      // command was just taught to display.
      const result = (await experimentResultsCommand({
        experimentSlug: "exp",
        options: { filter: "failed" },
      })) as { data: { dataset: unknown[]; evaluations: { evaluator: string }[] } };

      expect(result.data.dataset.length).toBeGreaterThan(0);
      expect(result.data.evaluations.some((e) => e.evaluator === "target_comparison")).toBe(true);
    });
  });

  describe("given only the comparison failed and --target names one target", () => {
    /** @scenario "A failed comparison does not fail a row of the target --target names" */
    it("shows no rows under --filter failed, since nothing failed on that target", async () => {
      const result = (await experimentResultsCommand({
        experimentSlug: "exp",
        options: { filter: "failed", target: "target_b" },
      })) as { data: { dataset: unknown[]; evaluations: unknown[] } };

      expect(result.data.dataset).toEqual([]);
      expect(result.data.evaluations).toEqual([]);
    });

    /** @scenario "A failed comparison does not fail a row of the target --target names" */
    it("leaves the comparison verdict out of the answer for that target", async () => {
      const result = (await experimentResultsCommand({
        experimentSlug: "exp",
        options: { target: "target_b" },
      })) as { data: { evaluations: { evaluator: string; targetId: string }[] } };

      expect(result.data.evaluations.map((e) => [e.evaluator, e.targetId])).toEqual([
        ["quality", "target_b"],
      ]);
    });
  });

  describe("given nothing failed at all", () => {
    it("shows no rows under --filter failed", async () => {
      mockGetRunResults2.mockResolvedValue({
        ...comparisonFailedResults,
        evaluations: comparisonFailedResults.evaluations.map((e) =>
          e.status === "error" ? { ...e, status: "processed", score: 1, label: "target_a" } : e,
        ),
      });

      const result = (await experimentResultsCommand({
        experimentSlug: "exp",
        options: { filter: "failed" },
      })) as { data: { dataset: unknown[] } };

      expect(result.data.dataset.length).toBe(0);
    });
  });
});

describe("evaluatorColumnHeaders()", () => {
  describe("when an evaluator shares a name with a fixed table column", () => {
    it("gives that evaluator its own header and leaves the others as named", () => {
      expect(
        evaluatorColumnHeaders({ evaluatorNames: ["Row", "Status", "exact match", "#", "Target"] }),
      ).toEqual([
        { name: "Row", header: "Row (evaluator)" },
        { name: "Status", header: "Status (evaluator)" },
        { name: "exact match", header: "exact match" },
        { name: "#", header: "# (evaluator)" },
        { name: "Target", header: "Target (evaluator)" },
      ]);
    });
  });

  describe("when another evaluator already uses the generated header", () => {
    it("picks a header no other column uses", () => {
      expect(evaluatorColumnHeaders({ evaluatorNames: ["Row", "Row (evaluator)"] })).toEqual([
        { name: "Row", header: "Row (evaluator 2)" },
        { name: "Row (evaluator)", header: "Row (evaluator)" },
      ]);
    });
  });
});
