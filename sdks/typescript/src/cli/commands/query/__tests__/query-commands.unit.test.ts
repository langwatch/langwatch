/**
 * The `langwatch query` family: a statement sent as written, parameters bound
 * as given, a keyset walk that rebinds the cursor, and a refusal before any
 * request. @see specs/analytics/lwql-cli-query.feature
 * @see specs/typescript-sdk/cli-cross-project-access.feature
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { MockInstance } from "vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AGENT_MODE_ENV_VARS } from "../../../utils/output";

const mockQuery = vi.fn();
let stdoutWrite: MockInstance<(chunk: unknown) => boolean>;

vi.mock("@/client-sdk/services/query/query-api.service", async (importOriginal) => {
  const actual: Record<string, unknown> = await importOriginal();
  return { ...actual, QueryApiService: vi.fn() };
});

vi.mock("../../../utils/apiKey", () => ({
  resolveCredentials: vi.fn(async () => ({
    apiKey: "test-key",
    source: "env",
    endpoint: "https://app.langwatch.ai",
    projectId: "project-1",
  })),
}));

const spinnerFail = vi.hoisted(() => vi.fn());

vi.mock("ora", () => ({
  default: () => ({
    start: vi.fn().mockReturnThis(),
    succeed: vi.fn(),
    fail: spinnerFail,
  }),
}));

class ProcessExitError extends Error {
  constructor(public code: number) {
    super(`process.exit(${code})`);
  }
}

import { QueryApiService } from "@/client-sdk/services/query/query-api.service";

import { resolveCredentials } from "../../../utils/apiKey";
import { runQueryCommand } from "../run";

const RESULT = {
  columns: [
    { name: "TraceId", type: "String" },
    { name: "OccurredAt", type: "DateTime64(3)" },
  ],
  rows: [
    { TraceId: "t1", OccurredAt: "2026-09-01 00:00:00.000" },
    { TraceId: "t2", OccurredAt: "2026-09-02 00:00:00.000" },
  ],
  statistics: { elapsedMs: 4, rowsRead: 2, bytesRead: 10, rowsReturned: 2 },
  truncated: false,
  followsTimeWindow: false,
  followsGranularity: false,
  diagnostics: [],
};

/** The note a slow run answers with, as the server words it. */
const SLOW_QUERY_NOTE = {
  code: "SLOW_QUERY",
  message:
    "Slow query: the database spent 12.4 s on it and read 4.2 GB in 310,000,000 rows. The likely heavy part: it reads spans.CapturedInput. To make it faster: 1) Leave spans.CapturedInput out until other filters have narrowed the rows.",
};

/**
 * A keyset page, which projects its two ordering columns under the cursor
 * parameters' own names. That aliasing is what the walk reads the next page's
 * cursor from, so a fixture without it is not a keyset result.
 */
const KEYSET_RESULT = {
  ...RESULT,
  columns: [
    { name: "after_id", type: "String" },
    { name: "after_ts", type: "DateTime64(3)" },
  ],
  rows: [
    { after_id: "t1", after_ts: "2026-09-01 00:00:00.000" },
    { after_id: "t2", after_ts: "2026-09-02 00:00:00.000" },
  ],
};

let savedAgentEnv: Record<string, string | undefined> = {};

beforeEach(async () => {
  vi.clearAllMocks();
  savedAgentEnv = Object.fromEntries(AGENT_MODE_ENV_VARS.map((name) => [name, process.env[name]]));
  for (const name of AGENT_MODE_ENV_VARS) delete process.env[name];

  mockQuery.mockResolvedValue(RESULT);
  // A plain function, not an arrow: the command calls `new QueryApiService()`,
  // and an arrow implementation is not constructible.
  vi.mocked(QueryApiService).mockImplementation(function () {
    return {
      query: mockQuery,
    } as unknown as InstanceType<typeof QueryApiService>;
  } as unknown as typeof QueryApiService);

  vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  stdoutWrite = vi
    .spyOn(process.stdout, "write")
    .mockImplementation(() => true) as unknown as MockInstance<(chunk: unknown) => boolean>;
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new ProcessExitError(code as number);
  });
});

afterEach(() => {
  for (const [name, value] of Object.entries(savedAgentEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  vi.restoreAllMocks();
});

describe("runQueryCommand", () => {
  describe("when the statement is the argument", () => {
    /** @scenario "A statement given as an argument is sent as written" */
    it("sends it unchanged", async () => {
      await runQueryCommand("SELECT 1", {});
      expect(mockQuery).toHaveBeenCalledWith({ sql: "SELECT 1" });
    });
  });

  describe("when the statement is a file", () => {
    /** @scenario "A statement can come from a file" */
    it("sends the file's contents unchanged", async () => {
      const dir = mkdtempSync(join(tmpdir(), "lw-query-"));
      const file = join(dir, "q.sql");
      writeFileSync(file, "SELECT 2\n");
      await runQueryCommand(undefined, { sqlFile: file });
      expect(mockQuery).toHaveBeenCalledWith({ sql: "SELECT 2\n" });
    });
  });

  describe("when both a statement and a file are given", () => {
    /** @scenario "A statement and a statement file together are refused" */
    it("refuses before making a request", async () => {
      await expect(runQueryCommand("SELECT 1", { sqlFile: "/nowhere.sql" })).rejects.toThrow(
        ProcessExitError,
      );
      expect(mockQuery).not.toHaveBeenCalled();
    });
  });

  describe("when neither a statement nor a file is given", () => {
    it("refuses with an example", async () => {
      await expect(runQueryCommand(undefined, {})).rejects.toThrow(ProcessExitError);
      expect(mockQuery).not.toHaveBeenCalled();
    });
  });

  describe("when parameters are given", () => {
    /** @scenario "Bound parameters are passed through" */
    it("binds every repetition of the flag", async () => {
      await runQueryCommand("SELECT {a:String}", { param: ["a=1", "b=two"] });
      expect(mockQuery).toHaveBeenCalledWith({
        sql: "SELECT {a:String}",
        parameters: { a: "1", b: "two" },
      });
    });

    /** @scenario "A parameter without a value is refused" */
    it("refuses one with no equals sign", async () => {
      await expect(runQueryCommand("SELECT 1", { param: ["bare"] })).rejects.toThrow(
        ProcessExitError,
      );
      expect(mockQuery).not.toHaveBeenCalled();
    });
  });

  describe("when a period is given", () => {
    /** @scenario "The period flags fill the statement's reserved window parameters" */
    it("sends it as the time window", async () => {
      await runQueryCommand("SELECT 1", { start: "2026-01-01", end: "2026-01-02" });
      expect(mockQuery).toHaveBeenCalledWith({
        sql: "SELECT 1",
        timeWindow: { start: "2026-01-01", end: "2026-01-02" },
      });
    });

    /** @scenario "A start without an end is refused" */
    it("refuses one end of it", async () => {
      await expect(runQueryCommand("SELECT 1", { start: "2026-01-01" })).rejects.toThrow(
        ProcessExitError,
      );
      expect(mockQuery).not.toHaveBeenCalled();
    });
  });

  describe("when a row limit is given", () => {
    /** @scenario "The row limit is applied to what is printed" */
    it("keeps only that many rows", async () => {
      const result = await runQueryCommand("SELECT 1", { limit: "1" });
      expect((result as { data: { rows: unknown[] } }).data.rows).toHaveLength(1);
    });

    it("refuses a limit that is not a whole number", async () => {
      await expect(runQueryCommand("SELECT 1", { limit: "0" })).rejects.toThrow(ProcessExitError);
    });
  });

  describe("when the format is the default", () => {
    // The payload is the rows with the run's params and diagnostics beside them (owner: "they
    // get the params back as part of the success or final state object in the response").
    /** @scenario "The table format prints the result's own columns" */
    it("returns the rows for the table renderer to print", async () => {
      const result = await runQueryCommand("SELECT 1", {});
      const { data, table } = result as {
        data: { rows: Record<string, unknown>[] };
        table: () => void;
      };
      expect(Object.keys(data.rows[0] ?? {})).toEqual(["TraceId", "OccurredAt"]);
      expect(typeof table).toBe("function");
    });
  });

  describe("when the format is a machine one", () => {
    it("writes the rendered bytes rather than a command result", async () => {
      const result = await runQueryCommand("SELECT 1", { format: "jsonl" });
      expect(result).toBeUndefined();
      const written = stdoutWrite.mock.calls[0]?.[0];
      expect(String(written).trim().split("\n")).toHaveLength(2);
    });

    it("refuses a format it does not have", async () => {
      await expect(runQueryCommand("SELECT 1", { format: "yaml" })).rejects.toThrow(
        ProcessExitError,
      );
    });
  });

  describe("when an output file is given", () => {
    /** @scenario "The output file flag writes the result instead of printing it" */
    it("writes the file and prints nothing to standard output", async () => {
      const dir = mkdtempSync(join(tmpdir(), "lw-query-out-"));
      const file = join(dir, "rows.jsonl");
      await runQueryCommand("SELECT 1", { format: "jsonl", out: file });
      expect(readFileSync(file, "utf-8").trim().split("\n")).toHaveLength(2);
      expect(stdoutWrite).not.toHaveBeenCalled();
    });
  });

  describe("when the caller asks for keyset paging", () => {
    /** @scenario "Keyset paging refuses a statement that does not declare the cursor parameters" */
    it("refuses a statement with no cursor parameters", async () => {
      await expect(
        runQueryCommand("SELECT 1", { pageBy: "keyset", format: "jsonl" }),
      ).rejects.toThrow(ProcessExitError);
      expect(mockQuery).not.toHaveBeenCalled();
    });

    it("refuses a paging mode it does not have", async () => {
      await expect(runQueryCommand("SELECT 1", { pageBy: "offset" })).rejects.toThrow(
        ProcessExitError,
      );
    });

    const KEYSET_SQL =
      "SELECT TraceId, OccurredAt FROM analytics.traces WHERE (OccurredAt, TraceId) > ({after_ts:DateTime64(3)}, {after_id:String}) ORDER BY OccurredAt, TraceId LIMIT 2";

    /** @scenario "Keyset paging rebinds the cursor parameters between pages" */
    it("rebinds the cursor to the last row of the page before it", async () => {
      mockQuery
        .mockResolvedValueOnce(KEYSET_RESULT)
        .mockResolvedValueOnce({ ...KEYSET_RESULT, rows: [KEYSET_RESULT.rows[0]] })
        .mockResolvedValue({ ...KEYSET_RESULT, rows: [] });

      await runQueryCommand(KEYSET_SQL, { pageBy: "keyset", format: "jsonl" });

      expect(mockQuery.mock.calls[0]?.[0].parameters).toEqual({
        after_ts: "1970-01-01 00:00:00.000",
        after_id: "",
      });
      expect(mockQuery.mock.calls[1]?.[0].parameters).toEqual({
        after_ts: "2026-09-02 00:00:00.000",
        after_id: "t2",
      });
    });

    it("keeps the diagnostics of every page, the later ones included", async () => {
      mockQuery
        .mockResolvedValueOnce(KEYSET_RESULT)
        .mockResolvedValueOnce({
          ...KEYSET_RESULT,
          rows: [KEYSET_RESULT.rows[0]],
          diagnostics: [SLOW_QUERY_NOTE],
        })
        .mockResolvedValue({ ...KEYSET_RESULT, rows: [] });
      const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

      await runQueryCommand(KEYSET_SQL, { pageBy: "keyset", format: "jsonl" });

      expect(stderr).toHaveBeenCalledWith(
        `${JSON.stringify({ diagnostics: [SLOW_QUERY_NOTE] })}\n`,
      );
    });

    it("sends the identical statement on every page", async () => {
      mockQuery
        .mockResolvedValueOnce(KEYSET_RESULT)
        .mockResolvedValueOnce({ ...KEYSET_RESULT, rows: [KEYSET_RESULT.rows[0]] })
        .mockResolvedValue({ ...KEYSET_RESULT, rows: [] });

      await runQueryCommand(KEYSET_SQL, { pageBy: "keyset", format: "jsonl" });

      const statements = new Set(mockQuery.mock.calls.map((call) => call[0].sql as string));
      expect([...statements]).toEqual([KEYSET_SQL]);
    });

    /** @scenario "Keyset paging stops when a page comes back short" */
    it("stops after a page shorter than the one before it", async () => {
      mockQuery.mockResolvedValueOnce(KEYSET_RESULT).mockResolvedValueOnce({
        ...KEYSET_RESULT,
        rows: [KEYSET_RESULT.rows[0]],
      });

      await runQueryCommand(KEYSET_SQL, { pageBy: "keyset", format: "jsonl" });

      expect(mockQuery).toHaveBeenCalledTimes(2);
    });

    /**
     * `--limit` is a budget for the walk. Slicing each page to it separately
     * writes the limit once per page, which is how a 150-row export comes back
     * with 200 rows in it.
     */
    /** @scenario "The row limit bounds the whole keyset walk, not each page" */
    it("writes the limit across every page rather than per page", async () => {
      mockQuery.mockResolvedValue(KEYSET_RESULT);

      await runQueryCommand(KEYSET_SQL, {
        pageBy: "keyset",
        format: "jsonl",
        limit: "3",
      });

      const written = stdoutWrite.mock.calls.map((call) => String(call[0])).join("");
      const lines = written.split("\n").filter((line) => line.trim().length > 0);
      expect(lines).toHaveLength(3);
    });

    /**
     * Without the aliases the cursor would be guessed from the row's shape,
     * and a statement projecting any other timestamp first would page over the
     * wrong rows with nothing in the output to say so.
     */
    /** @scenario "A keyset statement that does not project its cursor columns is refused" */
    it("refuses a statement that projects neither cursor column", async () => {
      mockQuery.mockResolvedValue(RESULT);

      await expect(
        runQueryCommand(KEYSET_SQL, { pageBy: "keyset", format: "jsonl" }),
      ).rejects.toThrow(ProcessExitError);
    });
  });
});

describe("runQueryCommand across projects", () => {
  const PAGED_SQL =
    "SELECT TraceId AS after_id, OccurredAt AS after_ts FROM analytics.traces WHERE (OccurredAt, TraceId) > ({after_ts:DateTime64(3)}, {after_id:String}) ORDER BY OccurredAt, TraceId LIMIT 2";

  describe("when no --project is given", () => {
    /** @scenario "query run reads every project the login reaches unless --project narrows it" */
    it("sends no projectId, although the credential resolved a project", async () => {
      await runQueryCommand("SELECT 1", {});

      expect(mockQuery).toHaveBeenCalledWith({ sql: "SELECT 1" });
      expect(mockQuery.mock.calls[0]?.[0]).not.toHaveProperty("projectId");
    });
  });

  describe("when --project names a project", () => {
    beforeEach(() => {
      vi.mocked(resolveCredentials).mockResolvedValueOnce({
        apiKey: "test-key",
        source: "session",
        endpoint: "https://app.langwatch.ai",
        projectId: "project_b",
      });
    });

    /** @scenario "query run follows --project" */
    it("sends the resolved project id, not the slug, as projectId", async () => {
      await runQueryCommand("SELECT 1", { project: "proj-b" });

      expect(resolveCredentials).toHaveBeenCalledWith({ project: "proj-b" });
      expect(mockQuery).toHaveBeenCalledWith({ sql: "SELECT 1", projectId: "project_b" });
    });

    it("sends it on every page of a keyset walk", async () => {
      mockQuery
        .mockResolvedValueOnce(KEYSET_RESULT)
        .mockResolvedValueOnce({ ...KEYSET_RESULT, rows: [KEYSET_RESULT.rows[0]] })
        .mockResolvedValue({ ...KEYSET_RESULT, rows: [] });

      await runQueryCommand(PAGED_SQL, { pageBy: "keyset", format: "jsonl", project: "proj-b" });

      expect(mockQuery.mock.calls.length).toBeGreaterThan(1);
      expect(mockQuery.mock.calls.map((call) => call[0].projectId)).toEqual(
        mockQuery.mock.calls.map(() => "project_b"),
      );
    });
  });
});

describe("runQueryCommand with --projects and --sources", () => {
  /** @scenario "QP19 The CLI sends the parameters and returns the params in the result" */
  it("sends the named projects and sources as lists", async () => {
    await runQueryCommand("SELECT 1", { projects: "A, B", sources: "application,langy" });

    expect(mockQuery).toHaveBeenCalledWith({
      sql: "SELECT 1",
      projects: ["A", "B"],
      sources: ["application", "langy"],
    });
  });

  /** @scenario "QP19 The CLI sends the parameters and returns the params in the result" */
  it("prints what the run was bound to under the table", async () => {
    mockQuery.mockResolvedValue({
      ...RESULT,
      params: { dashboard_context_projects: ["A"] },
    });

    const result = await runQueryCommand("SELECT 1", { projects: "A" });
    (result as { table: () => void }).table();

    const printed = vi.mocked(console.log).mock.calls.flat().join("\n");
    expect(printed).toContain('Ran with {"dashboard_context_projects":["A"]}');
  });

  /** @scenario "QP03f projects accepts the word all for every project the caller can read" */
  it('sends "all" as the string when --projects is all', async () => {
    await runQueryCommand("SELECT 1", { projects: "all" });

    expect(mockQuery).toHaveBeenCalledWith({ sql: "SELECT 1", projects: "all" });
  });

  /** @scenario "QP03f projects accepts the word all for every project the caller can read" */
  it("refuses all mixed with ids, before anything is sent", async () => {
    await expect(runQueryCommand("SELECT 1", { projects: "all,proj_x" })).rejects.toThrow(
      ProcessExitError,
    );
    expect(mockQuery).not.toHaveBeenCalled();
  });

  /** @scenario "QP03e The CLI and the MCP tool tell the user to pass the projects" */
  it("refuses --project beside --projects before it reads any credential", async () => {
    await expect(
      runQueryCommand("SELECT 1", { project: "my-slug", projects: "proj_x" }),
    ).rejects.toThrow(ProcessExitError);

    expect(vi.mocked(console.error).mock.calls.flat().join("\n")).toContain("pass one of them");
    expect(mockQuery).not.toHaveBeenCalled();
    expect(resolveCredentials).not.toHaveBeenCalled();
  });

  /** @scenario "QP03e The CLI and the MCP tool tell the user to pass the projects" */
  it("refuses a bad --sources list before it reads any credential", async () => {
    await expect(runQueryCommand("SELECT 1", { sources: " , " })).rejects.toThrow(ProcessExitError);

    expect(resolveCredentials).not.toHaveBeenCalled();
  });

  /** @scenario "QP03f projects accepts the word all for every project the caller can read" */
  it("reads All and ALL as the word all", async () => {
    await runQueryCommand("SELECT 1", { projects: "ALL" });

    expect(mockQuery).toHaveBeenCalledWith(expect.objectContaining({ projects: "all" }));
  });

  /** @scenario "QP19 The CLI sends the parameters and returns the params in the result" */
  it("prints nothing about params when the statement declared no placeholder", async () => {
    mockQuery.mockResolvedValue({ ...RESULT, params: {} });

    const result = await runQueryCommand("SELECT 1", { projects: "A" });
    (result as { table: () => void }).table();

    expect(vi.mocked(console.log).mock.calls.flat().join("\n")).not.toContain("Ran with");
  });

  /** @scenario "QP03e The CLI and the MCP tool tell the user to pass the projects" */
  it("tells the user to pass --projects when the platform asks for them", async () => {
    mockQuery.mockRejectedValue(
      Object.assign(
        new Error('Name the projects to query: send `projects`, a list of project ids, or "all"'),
        {
          code: "projects_required",
          kind: "projects_required",
          httpStatus: 422,
          meta: {},
          isHandled: true,
        },
      ),
    );

    await expect(runQueryCommand("SELECT 1", {})).rejects.toThrow(ProcessExitError);

    const printed = vi.mocked(console.error).mock.calls.flat().join("\n");
    expect(printed).toContain(
      "Name the projects to query: pass --projects <id,id>, or --projects all",
    );
    expect(printed).not.toMatch(/project_[a-z0-9]+/);
  });
});

describe("runQueryCommand when the key reads no project", () => {
  /** @scenario "QP03j A key that reads no project is told so, not asked to name one" */
  it("shows the platform's message, not a request to pass --projects", async () => {
    mockQuery.mockRejectedValue(
      Object.assign(new Error("This key reads no project. Ask an admin to grant one"), {
        code: "projects_unreadable",
        kind: "projects_unreadable",
        httpStatus: 422,
        meta: {},
        isHandled: true,
      }),
    );

    await expect(runQueryCommand("SELECT 1", {})).rejects.toThrow(ProcessExitError);

    const printed = [
      ...vi.mocked(console.error).mock.calls.flat(),
      ...spinnerFail.mock.calls.flat(),
    ].join("\n");
    expect(printed).toContain("reads no project");
    expect(printed).not.toContain("pass --projects");
  });
});

describe("runQueryCommand with machine output", () => {
  const PARAMS = { dashboard_context_sources: ["application"], dashboard_context_projects: ["A"] };

  /** @scenario "QP19 The CLI sends the parameters and returns the params in the result" */
  it("returns params and diagnostics beside the rows in the success object", async () => {
    mockQuery.mockResolvedValue({ ...RESULT, params: PARAMS });

    const result = await runQueryCommand("SELECT 1", { projects: "A" });

    expect((result as { data: unknown }).data).toEqual({
      rows: RESULT.rows,
      params: PARAMS,
      diagnostics: RESULT.diagnostics,
    });
  });

  it("prints one JSON object with the rows and params for --format json", async () => {
    mockQuery.mockResolvedValue({ ...RESULT, params: PARAMS });

    await runQueryCommand("SELECT 1", { projects: "A", format: "json" });

    const printed = stdoutWrite.mock.calls.map(([chunk]) => String(chunk)).join("");
    expect(JSON.parse(printed)).toMatchObject({ rows: RESULT.rows, params: PARAMS });
  });

  it("keeps CSV and JSON lines to the rows and puts params on stderr", async () => {
    mockQuery.mockResolvedValue({ ...RESULT, params: PARAMS });
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    await runQueryCommand("SELECT 1", { projects: "A", format: "jsonl" });

    expect(stderr).toHaveBeenCalledWith(`${JSON.stringify({ params: PARAMS })}\n`);
  });

  it("puts the diagnostics on stderr for CSV and JSON lines", async () => {
    mockQuery.mockResolvedValue({ ...RESULT, diagnostics: [SLOW_QUERY_NOTE] });
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    await runQueryCommand("SELECT 1", { projects: "A", format: "csv" });

    expect(stderr).toHaveBeenCalledWith(`${JSON.stringify({ diagnostics: [SLOW_QUERY_NOTE] })}\n`);
  });

  it("refuses a blank --projects or --sources rather than reading the default", async () => {
    await expect(runQueryCommand("SELECT 1", { projects: "," })).rejects.toThrow(ProcessExitError);
    await expect(runQueryCommand("SELECT 1", { sources: "" })).rejects.toThrow(ProcessExitError);
  });
});

describe("runQueryCommand when the server says the query was slow", () => {
  /** @scenario "The CLI prints the SLOW_QUERY note verbatim" */
  it("prints the note's code and message, fixes included, after the table", async () => {
    mockQuery.mockResolvedValue({ ...RESULT, diagnostics: [SLOW_QUERY_NOTE] });

    const result = await runQueryCommand("SELECT 1", { projects: "A" });
    (result as { table: () => void }).table();

    const printed = vi.mocked(console.log).mock.calls.flat().join("\n");
    expect(printed).toContain(`SLOW_QUERY: ${SLOW_QUERY_NOTE.message}`);
  });
});
