/**
 * What the executor answers when the server does not know a function: a
 * statement calling one of our app functions names a deployment gap, never an
 * unknown error. Driven through a stubbed driver; the claim is the mapping.
 * @see specs/lwql/app-functions.feature
 * @see specs/analytics/dashboard-widget-resilience.feature
 * @see specs/analytics/lwql-heavy-and-burst-resilience.feature
 * @see specs/lwql/api.feature
 * @see specs/lwql/isolation.feature
 */
import { inspect } from "node:util";

import { ClickHouseLogLevel } from "@clickhouse/client";
import { canonicalErrorFor } from "@langwatch/api/rest";
import { describe, expect, it, vi } from "vitest";

import { LWQL_CONNECTION_LIMIT_RETRY } from "../../../rules/lwql-connection-limit.rules.ts";
import { ClickHouseLangWatchQLExecutorRepository } from "../clickhouse.langwatch-ql-executor.repository.ts";

const { queryMock, clientOptions } = vi.hoisted(() => ({
  queryMock: vi.fn(),
  clientOptions: [] as unknown[],
}));

vi.mock("@clickhouse/client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createClient: (options: unknown) => {
    clientOptions.push(options);
    return { query: queryMock, close: async () => undefined };
  },
}));

/** A capability as production derives it: sha256 hex. */
const TENANT_A_CAPABILITY = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
/** The projects a run is scoped to, which the query log's comment names. */
const PROJECT_IDS = ["project-a"];

const executor = ClickHouseLangWatchQLExecutorRepository.create({
  connection: {
    url: "http://clickhouse.invalid:8123",
    username: "lwql_reader",
    password: "unused",
    database: "analytics",
    tenantSetting: "custom_api_key_hash",
  },
});

const refusalOf = (sql: string) =>
  executor.execute({ sql, projectIds: PROJECT_IDS, tenantCapability: TENANT_A_CAPABILITY }).then(
    () => ({ code: "none", fault: "none", httpStatus: 0 }),
    (error: { code?: string; fault?: string; httpStatus?: number }) => ({
      code: error.code,
      fault: error.fault,
      httpStatus: error.httpStatus,
    }),
  );

/** Whether a retry may clear a refusal, as `retryable` tells every client. */
const retryableOf = (sql: string) =>
  executor.execute({ sql, projectIds: PROJECT_IDS, tenantCapability: TENANT_A_CAPABILITY }).then(
    () => undefined,
    (error: { retryable?: boolean }) => error.retryable,
  );

const unknownFunction = () =>
  Object.assign(
    new Error("Code: 46. DB::Exception: Unknown function conversation. (UNKNOWN_FUNCTION)"),
    { code: "46", type: "UNKNOWN_FUNCTION" },
  );

describe("given a statement calling a catalogued app function", () => {
  describe("when the server has no such function", () => {
    /** @scenario "A query using an app function against a server with no such function refuses clearly" */
    it("refuses with lwql_app_function_unavailable, a platform fault, rather than an unknown error", async () => {
      queryMock.mockRejectedValueOnce(unknownFunction());

      const refusal = await refusalOf(
        "SELECT TraceId, conversation(ConversationId) AS transcript FROM analytics.traces",
      );

      expect(refusal).toEqual({
        code: "lwql_app_function_unavailable",
        fault: "platform",
        httpStatus: 503,
      });
    });
  });
});

describe("given a statement that calls no app function", () => {
  describe("when the server does not know a native function it used", () => {
    /** @scenario "An unknown native function is not reported as a missing app function" */
    it("translates the error normally rather than blaming the extraction functions", async () => {
      queryMock.mockRejectedValueOnce(unknownFunction());

      const refusal = await refusalOf("SELECT toBool(1) AS flag FROM analytics.traces");

      expect(refusal.code).not.toBe("lwql_app_function_unavailable");
    });
  });
});

/** As ClickHouse refuses a FROM naming a parameterised view that does not exist. */
const unknownTableFunction = (name: string) =>
  Object.assign(
    new Error(`Code: 46. DB::Exception: Unknown table function ${name}. (UNKNOWN_FUNCTION)`),
    { code: "46", type: "UNKNOWN_FUNCTION" },
  );

const FLOORED_READ =
  "SELECT count() AS n FROM analytics.trace_metrics__floor(lwql_floor = " +
  "toTimeZone(toDateTime64((subtractDays(now(), 7)), 3), timezone())) AS trace_metrics " +
  "WHERE OccurredAt >= subtractDays(now(), 7)";

/** As the floor rewrites a caller who wrote `` `analytics`.trace_metrics ``. */
const QUOTED_FLOORED_READ = FLOORED_READ.replace("analytics.", "`analytics`.");

describe("given a floored statement on a deployment whose twin is not provisioned yet", () => {
  describe("when the server reports the twin as an unknown table function", () => {
    /** @scenario "A twin the server reports as an unknown table function is unavailable" */
    it("refuses with lwql_unavailable, so the floor sends the statement as written", async () => {
      queryMock.mockRejectedValueOnce(unknownTableFunction("analytics.trace_metrics__floor"));

      expect((await refusalOf(FLOORED_READ)).code).toBe("lwql_unavailable");
    });
  });

  describe("when the statement quotes the twin's database", () => {
    /** @scenario "A twin the server reports as an unknown table function is unavailable" */
    it("refuses with lwql_unavailable, so the floor sends it as written", async () => {
      queryMock.mockRejectedValueOnce(unknownTableFunction("analytics.trace_metrics__floor"));

      expect((await refusalOf(QUOTED_FLOORED_READ)).code).toBe("lwql_unavailable");
    });
  });

  describe("when the refusal reaches a client", () => {
    it("is not retryable, since only provisioning adds the twin", async () => {
      queryMock.mockRejectedValueOnce(unknownTableFunction("analytics.trace_metrics__floor"));

      expect(await retryableOf(FLOORED_READ)).toBe(false);
    });
  });
});

describe("given a pass's read of a trace-ids twin on a deployment that lacks it", () => {
  describe("when the server reports the twin as an unknown table function", () => {
    /** @scenario "A pass reads its view as written while the trace-ids twin is not readable" */
    it("refuses with lwql_unavailable, so the pass reads the statement as written", async () => {
      queryMock.mockRejectedValueOnce(unknownTableFunction("analytics.traces__ids"));

      const read =
        "SELECT TraceId FROM analytics.traces__ids(lwql_trace_ids = " +
        "{lwql_pass_trace_ids:Array(String)}) AS traces";
      expect((await refusalOf(read)).code).toBe("lwql_unavailable");
    });
  });
});

describe("given a pass's read of the windowed twin on a deployment that lacks it", () => {
  describe("when the server reports the twin as an unknown table function", () => {
    /** @scenario "A pass reads traces as written while the windowed twin is not readable" */
    it("refuses with lwql_unavailable, so the pass reads the statement as written", async () => {
      queryMock.mockRejectedValueOnce(unknownTableFunction("analytics.traces__window"));

      const read =
        "SELECT TraceId FROM analytics.traces__window(" +
        "lwql_window_from = now(), lwql_window_to = now()) AS traces";
      expect((await refusalOf(read)).code).toBe("lwql_unavailable");
    });
  });
});

/** The driver's error passed through untranslated, as an unmapped code 46 always was. */
const UNMAPPED_UNKNOWN_FUNCTION = { code: "46", fault: undefined, httpStatus: undefined };

describe("given an unknown function that is not a floored twin", () => {
  describe("when a statement reading no twin names an unknown table function", () => {
    /** @scenario "A twin the server reports as an unknown table function is unavailable" */
    it("passes the driver's error through, as before", async () => {
      queryMock.mockRejectedValueOnce(unknownTableFunction("nosuchtf"));

      expect(await refusalOf("SELECT 1 FROM nosuchtf(1)")).toEqual(UNMAPPED_UNKNOWN_FUNCTION);
    });
  });

  describe("when the named twin is not the one the statement reads", () => {
    /** @scenario "A twin the server reports as an unknown table function is unavailable" */
    it("passes the driver's error through, as before", async () => {
      queryMock.mockRejectedValueOnce(unknownTableFunction("analytics.trace_metrics__floor"));
      const sql = QUOTED_FLOORED_READ.replace("trace_metrics__floor(", "span_metrics__floor(");

      expect(await refusalOf(sql)).toEqual(UNMAPPED_UNKNOWN_FUNCTION);
    });
  });

  describe("when a floored statement calls a native function the server lacks", () => {
    /** @scenario "A twin the server reports as an unknown table function is unavailable" */
    it("passes the driver's error through, though the quoted statement names the twin", async () => {
      const sql = FLOORED_READ.replace("count() AS n", "nosuchfn(1) AS n");
      queryMock.mockRejectedValueOnce(
        Object.assign(
          new Error(
            `Code: 46. DB::Exception: Function with name \`nosuchfn\` does not exist. In scope ${sql}. (UNKNOWN_FUNCTION)`,
          ),
          { code: "46", type: "UNKNOWN_FUNCTION" },
        ),
      );

      expect(await refusalOf(sql)).toEqual(UNMAPPED_UNKNOWN_FUNCTION);
    });
  });

  describe("when an app function is unknown in a statement that also reads a twin", () => {
    /** @scenario "A twin the server reports as an unknown table function is unavailable" */
    it("still refuses with lwql_app_function_unavailable", async () => {
      queryMock.mockRejectedValueOnce(unknownFunction());

      const refusal = await refusalOf(
        FLOORED_READ.replace("count() AS n", "conversation(ConversationId) AS transcript"),
      );

      expect(refusal.code).toBe("lwql_app_function_unavailable");
    });
  });
});

describe("given the LangWatchQL identity is running as many statements as it may", () => {
  describe("when the server refuses one more", () => {
    /** @scenario "A busy query service is a named, retryable refusal" */
    it("refuses with lwql_busy, a retryable platform fault, rather than an unknown error", async () => {
      queryMock.mockRejectedValueOnce(
        Object.assign(
          new Error(
            "Code: 202. DB::Exception: Too many simultaneous queries for user lwql_reader. Current: 10, maximum: 10. (TOO_MANY_SIMULTANEOUS_QUERIES)",
          ),
          { code: "202", type: "TOO_MANY_SIMULTANEOUS_QUERIES" },
        ),
      );

      const refusal = await executor
        .execute({
          sql: "SELECT 1",
          projectIds: PROJECT_IDS,
          tenantCapability: TENANT_A_CAPABILITY,
        })
        .then(
          () => ({}),
          (error: { code?: string; fault?: string; httpStatus?: number; retryable?: boolean }) => ({
            code: error.code,
            fault: error.fault,
            httpStatus: error.httpStatus,
            retryable: error.retryable,
          }),
        );

      expect(refusal).toEqual({
        code: "lwql_busy",
        fault: "platform",
        httpStatus: 503,
        retryable: true,
      });
    });
  });
});

describe("given a statement the server rejects as written", () => {
  describe.each([
    [
      "driver properties",
      () => Object.assign(new Error("boom"), { code: "184", type: "ILLEGAL_AGGREGATION" }),
    ],
    [
      "raw HTTP text",
      () =>
        new Error(
          "Code: 184. DB::Exception: Aggregate function any(trace_id) AS trace_id is found in WHERE in query. (ILLEGAL_AGGREGATION)",
        ),
    ],
  ])("when the refusal arrives as %s", (_form, refusal) => {
    /** @scenario "A query the database rejects as written is refused as the caller's fault" */
    it("refuses with lwql_invalid_query, a customer fault, rather than a 500", async () => {
      queryMock.mockRejectedValueOnce(refusal());

      expect(
        await refusalOf(
          "SELECT any(trace_id) AS trace_id FROM analytics.traces WHERE trace_id = 'x'",
        ),
      ).toEqual({
        code: "lwql_invalid_query",
        fault: "customer",
        httpStatus: 400,
      });
    });
  });
});

describe("given a refusal that describes the deployment", () => {
  describe("when the server reports a missing object", () => {
    /** @scenario "A refusal that describes the deployment is not reported as an invalid query" */
    it("keeps lwql_unavailable ahead of the invalid-query mapping", async () => {
      queryMock.mockRejectedValueOnce(
        Object.assign(new Error("boom"), { code: "60", type: "UNKNOWN_TABLE" }),
      );

      expect((await refusalOf("SELECT 1 FROM analytics.traces")).code).toBe("lwql_unavailable");
    });

    it("is not retryable, since only provisioning brings the object back", async () => {
      queryMock.mockRejectedValueOnce(
        Object.assign(new Error("boom"), { code: "60", type: "UNKNOWN_TABLE" }),
      );

      expect(await retryableOf("SELECT 1 FROM analytics.traces")).toBe(false);
    });
  });
});

describe("given a bound parameter whose value does not fit its declared type", () => {
  describe("when the server refuses it as BAD_QUERY_PARAMETER", () => {
    /** @scenario "A parameter value that does not fit its declared type is refused with the parameter named" */
    it("refuses with lwql_parameter_invalid, a customer 400 naming only the parameter", async () => {
      queryMock.mockRejectedValueOnce(
        Object.assign(
          new Error(
            "Value last tuesday cannot be parsed as DateTime64(3) for query parameter 'start' because it isn't parsed completely: only 0 of 12 bytes was parsed: .",
          ),
          { code: "457", type: "BAD_QUERY_PARAMETER" },
        ),
      );

      const refusal = await executor
        .execute({
          sql: "SELECT count() FROM analytics.traces WHERE OccurredAt >= {start:DateTime64(3)}",
          projectIds: PROJECT_IDS,
          tenantCapability: TENANT_A_CAPABILITY,
        })
        .then(
          () => null,
          (error: { code?: string; fault?: string; httpStatus?: number; meta?: unknown }) => ({
            code: error.code,
            fault: error.fault,
            httpStatus: error.httpStatus,
            meta: error.meta,
          }),
        );

      expect(refusal).toEqual({
        code: "lwql_parameter_invalid",
        fault: "customer",
        httpStatus: 400,
        meta: { parameter: "start" },
      });
    });
  });
});

describe("given date-time parameters bound as ISO instants", () => {
  describe("when the executor sends them", () => {
    /** @scenario "An ISO instant bound to a date-time parameter is sent as the same moment the server can read" */
    it("sends Unix seconds for that moment and leaves every other value as bound", async () => {
      queryMock.mockResolvedValueOnce({ json: async () => ({ data: [], meta: [] }) });

      await executor.execute({
        sql:
          "SELECT count() FROM analytics.traces WHERE OccurredAt >= {start:DateTime64(3, 'UTC')}" +
          " AND toStartOfDay(OccurredAt) = {day:DateTime} AND OccurredAt < {end:Nullable(DateTime64(3))}" +
          " AND TraceId = {label:String}",
        parameters: {
          start: "2026-11-01T00:00:00Z",
          day: "2026-11-01T02:00:00+02:00",
          end: "2026-11-02 00:00:00.000",
          label: "2026-11-01T00:00:00Z",
        },
        projectIds: PROJECT_IDS,
        tenantCapability: TENANT_A_CAPABILITY,
      });

      expect(queryMock.mock.lastCall?.[0].query_params).toEqual({
        start: "1793491200.000000000",
        day: "1793491200",
        end: "2026-11-02 00:00:00.000",
        label: "2026-11-01T00:00:00Z",
      });
    });

    it("leaves a name declared as both DateTime and DateTime64 as bound", async () => {
      queryMock.mockResolvedValueOnce({ json: async () => ({ data: [], meta: [] }) });

      await executor.execute({
        sql: "SELECT {t:DateTime} AS a, {t:DateTime64(9)} AS b FROM analytics.traces",
        parameters: { t: "2026-11-01T00:00:00.5Z" },
        projectIds: PROJECT_IDS,
        tenantCapability: TENANT_A_CAPABILITY,
      });

      expect(queryMock.mock.lastCall?.[0].query_params).toEqual({ t: "2026-11-01T00:00:00.5Z" });
    });

    /** @scenario "Placeholder text inside a string literal or comment does not change a bound value" */
    it("ignores placeholder text inside string literals, quoted identifiers and comments", async () => {
      queryMock.mockResolvedValueOnce({ json: async () => ({ data: [], meta: [] }) });

      await executor.execute({
        sql:
          "SELECT {s:String} AS v, 'it''s {s:DateTime}' AS a, 'x\\' {s:DateTime}' AS b," +
          " `{s:DateTime}` AS c -- {s:DateTime}\n" +
          "/* {s:DateTime} /* nested */ {s:DateTime} */ # {s:DateTime}\n" +
          "FROM analytics.traces",
        parameters: { s: "2026-11-01T00:00:00Z" },
        projectIds: PROJECT_IDS,
        tenantCapability: TENANT_A_CAPABILITY,
      });

      expect(queryMock.mock.lastCall?.[0].query_params).toEqual({ s: "2026-11-01T00:00:00Z" });
    });

    it("ignores placeholder text inside heredoc strings and still reads the real one", async () => {
      queryMock.mockResolvedValueOnce({ json: async () => ({ data: [], meta: [] }) });

      await executor.execute({
        sql:
          "SELECT $$'$$, {s:String}, $$'{s:DateTime}$$, $q$it's$q$ AS x$y$z," +
          " {t:DateTime} FROM analytics.traces",
        parameters: { s: "2026-11-01T00:00:00Z", t: "2026-11-01T00:00:00Z" },
        projectIds: PROJECT_IDS,
        tenantCapability: TENANT_A_CAPABILITY,
      });

      expect(queryMock.mock.lastCall?.[0].query_params).toEqual({
        s: "2026-11-01T00:00:00Z",
        t: "1793491200",
      });
    });

    it("leaves a name declared as both String and DateTime as bound", async () => {
      queryMock.mockResolvedValueOnce({ json: async () => ({ data: [], meta: [] }) });

      await executor.execute({
        sql: "SELECT {s:String} AS v, {s:DateTime} AS w FROM analytics.traces",
        parameters: { s: "2026-11-01T00:00:00Z" },
        projectIds: PROJECT_IDS,
        tenantCapability: TENANT_A_CAPABILITY,
      });

      expect(queryMock.mock.lastCall?.[0].query_params).toEqual({ s: "2026-11-01T00:00:00Z" });
    });

    it("reads date-time types in any case and under LowCardinality", async () => {
      queryMock.mockResolvedValueOnce({ json: async () => ({ data: [], meta: [] }) });

      await executor.execute({
        sql:
          "SELECT {a:datetime}, {b:DATETIME64(3)}, {c:LowCardinality(DateTime)}," +
          " {d:Nullable( dateTime64(3, 'UTC') )}, {e:DateTime32} FROM analytics.traces",
        parameters: {
          e: "2026-11-01T00:00:00Z",
          a: "2026-11-01T00:00:00Z",
          b: "2026-11-01T00:00:00Z",
          c: "2026-11-01T00:00:00Z",
          d: "2026-11-01T00:00:00.25Z",
        },
        projectIds: PROJECT_IDS,
        tenantCapability: TENANT_A_CAPABILITY,
      });

      expect(queryMock.mock.lastCall?.[0].query_params).toEqual({
        a: "1793491200",
        b: "1793491200.000000000",
        c: "1793491200",
        d: "1793491200.250000000",
        e: "1793491200",
      });
    });
  });
});

describe("given a statement and its tenant capability", () => {
  describe("when the executor sends it", () => {
    /** @scenario "The capability never appears in a request URL or a server log" */
    it("carries the capability in the statement's only SETTINGS clause, not in the request settings", async () => {
      queryMock.mockReset();
      queryMock.mockResolvedValueOnce({
        json: async () => ({ data: [], meta: [], statistics: { elapsed: 0 } }),
      });

      await executor.execute({
        sql: "SELECT 1 -- a trailing comment;",
        projectIds: PROJECT_IDS,
        tenantCapability: TENANT_A_CAPABILITY,
      });

      const [request] = queryMock.mock.calls[0] as [
        { query: string; clickhouse_settings?: unknown },
      ];
      expect(request.clickhouse_settings).toBeUndefined();
      expect(request.query).toMatch(
        new RegExp(
          `\\nSETTINGS custom_api_key_hash = '${TENANT_A_CAPABILITY}', ` +
            "log_comment = 'lwql:project=project-a'$",
        ),
      );
      expect(request.query.match(/\bSETTINGS\b/g)).toHaveLength(1);
    });
  });

  describe("when the run is scoped to no project", () => {
    /** @scenario "The query log names the tenant without the raw key or its hash" */
    it("still sends, naming no project in the log comment", async () => {
      queryMock.mockReset();
      queryMock.mockResolvedValueOnce({
        json: async () => ({ data: [], meta: [], statistics: { elapsed: 0 } }),
      });

      await executor.execute({ sql: "SELECT 1", tenantCapability: "", projectIds: [] });

      const [request] = queryMock.mock.calls[0] as [{ query: string }];
      expect(request.query).toMatch(/, log_comment = 'lwql:project='$/);
    });
  });

  describe("when a project id could break out of the log comment", () => {
    /** @scenario "The query log names the tenant without the raw key or its hash" */
    it("refuses to inline it and sends nothing", async () => {
      queryMock.mockReset();

      await expect(
        executor.execute({
          sql: "SELECT 1",
          tenantCapability: TENANT_A_CAPABILITY,
          projectIds: ["project-a', log_comment = 'lwql:project=project-b"],
        }),
      ).rejects.toThrow("not safe to name in the query log");
      expect(queryMock).not.toHaveBeenCalled();
    });
  });

  describe("when the capability is not lowercase hex", () => {
    it("refuses to inline it and sends nothing", async () => {
      queryMock.mockReset();

      await expect(
        executor.execute({
          sql: "SELECT 1",
          projectIds: PROJECT_IDS,
          tenantCapability: "x' SETTINGS readonly = 0 --",
        }),
      ).rejects.toThrow("not lowercase hex");
      expect(queryMock).not.toHaveBeenCalled();
    });
  });
});

describe("given the server quotes the failing statement back in its error", () => {
  const TENANT_B_CAPABILITY = "60303ae22b998861bce3b28f33eec1be758a213c86c93c076dbe9f558c11c752";
  const joined = `${TENANT_A_CAPABILITY},${TENANT_B_CAPABILITY}`;
  const cause = new Error("the socket's own reason");
  const quoting = (code: string, type: string) =>
    Object.assign(
      new Error(
        `Code: ${code}. DB::Exception: failed at SETTINGS custom_api_key_hash = '${joined}'. (${type})`,
        { cause },
      ),
      { code, type },
    );

  for (const [code, type] of [
    ["62", "SYNTAX_ERROR"],
    ["47", "UNKNOWN_IDENTIFIER"],
  ] as const) {
    describe(`when it refuses with ${type}`, () => {
      /** @scenario "The capability never appears in a request URL or a server log" */
      it("throws a refusal whose message, stack and reasons hold no hash", async () => {
        const driverError = quoting(code, type);
        queryMock.mockRejectedValueOnce(driverError);

        const thrown = await executor
          .execute({
            sql: "SELECT nope FROM traces",
            projectIds: PROJECT_IDS,
            tenantCapability: joined,
          })
          .then(
            () => null,
            (error: unknown) => error,
          );

        const everything = inspect(thrown, { depth: 8 });
        expect(thrown).not.toBeNull();
        for (const value of [joined, TENANT_A_CAPABILITY, TENANT_B_CAPABILITY]) {
          expect(everything).not.toContain(value);
        }
        expect(everything).toContain("[HIDDEN]");
        // A copy, not the driver's error rewritten: its code, type and cause carried over.
        expect(driverError.message).toContain(joined);
        const [reason] = (thrown as { reasons?: unknown[] }).reasons ?? [];
        expect(reason).not.toBe(driverError);
        expect(reason).toMatchObject({ code, type, cause });
      });
    });
  }
});

describe("given 26.8's refusal whose scope text echoes the appended SETTINGS clause", () => {
  const echoing = () =>
    Object.assign(
      new Error(
        "Unknown expression identifier `Email` in scope SELECT Email FROM lwql_pgengine.annotations " +
          `SETTINGS custom_api_key_hash = '${TENANT_A_CAPABILITY}', log_comment = 'lwql:project=project-a'.`,
      ),
      { code: "47", type: "UNKNOWN_IDENTIFIER" },
    );

  describe("when the executor runs the statement", () => {
    /** @scenario "The capability never appears in a request URL or a server log" */
    it("hands the driver no logger of its own, and throws a refusal that holds no hash", async () => {
      expect(clientOptions).toContainEqual(
        expect.objectContaining({ log: { level: ClickHouseLogLevel.OFF } }),
      );
      queryMock.mockRejectedValueOnce(echoing());

      const thrown = await executor
        .execute({
          sql: "SELECT Email FROM annotations",
          projectIds: PROJECT_IDS,
          tenantCapability: TENANT_A_CAPABILITY,
        })
        .then(
          () => null,
          (error: unknown) => error,
        );

      expect(thrown).not.toBeNull();
      expect(inspect(thrown, { depth: 8 })).not.toContain(TENANT_A_CAPABILITY);
    });
  });
});

/** Message A of the key-map check's refusal, as specs/lwql/isolation.feature fixes it. */
const KEY_MAP_INCOMPLETE_MESSAGE =
  "LangWatchQL cannot answer: this organisation's key map on its own ClickHouse does not cover " +
  "every project in the query, or holds a row that conflicts with it. If this persists, contact " +
  "LangWatch support.";

/** As the driver parses ClickHouse's 395: the `throwIf` message first, then what was executing. */
const throwIfRaised = (message: string) =>
  Object.assign(new Error(message), { code: "395", type: "FUNCTION_THROW_IF_VALUE_IS_NON_ZERO" });

describe("given a run on a pushed placement", () => {
  describe("when the executor sends it with the key-map guard", () => {
    /** @scenario "The key-map check is added in one place, and only where the server holds key rows" */
    it("cross-joins the check over its own database's key map and binds its two parameters", async () => {
      queryMock.mockReset();
      queryMock.mockResolvedValueOnce({
        json: async () => ({ data: [], meta: [], statistics: { elapsed: 0 } }),
      });

      await executor.execute({
        sql: "SELECT TraceId FROM traces WHERE TraceId = {trace:String}",
        parameters: { trace: "t-1" },
        projectIds: PROJECT_IDS,
        tenantCapability: TENANT_A_CAPABILITY,
        keyMapGuard: { projectIds: PROJECT_IDS },
      });

      const [request] = queryMock.mock.calls[0] as [
        { query: string; query_params?: Record<string, unknown> },
      ];
      expect(request.query).toMatch(/^SELECT q\.\* FROM \(\n/);
      expect(request.query).toContain("CROSS JOIN (");
      expect(request.query).toContain("FROM analytics.lwql_project_keys");
      expect(request.query.match(/\bSETTINGS\b/g)).toHaveLength(1);
      expect(request.query_params).toEqual({
        trace: "t-1",
        lwql_guard_projects: PROJECT_IDS,
        lwql_guard_count: 1,
      });
    });

    /** @scenario "A caller's parameter named like the key-map check's is refused on a pushed placement" */
    it.each([
      ["supplies lwql_guard_count", "SELECT {n:UInt32}", { n: 1, lwql_guard_count: 99 }],
      ["declares lwql_guard_projects", "SELECT { lwql_guard_projects :Array(String)}", undefined],
    ])("refuses a caller that %s, before any SQL runs", async (_case, sql, parameters) => {
      queryMock.mockReset();

      const thrown = await executor
        .execute({
          sql,
          ...(parameters === undefined ? {} : { parameters }),
          projectIds: PROJECT_IDS,
          tenantCapability: TENANT_A_CAPABILITY,
          keyMapGuard: { projectIds: PROJECT_IDS },
        })
        .then(
          () => null,
          (error: { code?: string }) => error,
        );

      expect(thrown).toMatchObject({ code: "lwql_invalid_query" });
      expect(queryMock).not.toHaveBeenCalled();
    });
  });

  describe("when the run carries no key-map guard", () => {
    /** @scenario "Shared and postgres-mode runs are unchanged" */
    it("sends the statement unwrapped and binds no parameter of the check", async () => {
      queryMock.mockReset();
      queryMock.mockResolvedValueOnce({
        json: async () => ({ data: [], meta: [], statistics: { elapsed: 0 } }),
      });

      await executor.execute({
        sql: "SELECT 1",
        projectIds: PROJECT_IDS,
        tenantCapability: TENANT_A_CAPABILITY,
      });

      const [request] = queryMock.mock.calls[0] as [
        { query: string; query_params?: Record<string, unknown> },
      ];
      expect(request.query).not.toContain("CROSS JOIN");
      expect(request.query_params).toBeUndefined();
    });
  });

  describe("when the server's key-map check refuses the run", () => {
    it("refuses with lwql_unavailable and message A, never an unknown error", async () => {
      queryMock.mockRejectedValueOnce(
        throwIfRaised(
          "lwql_key_map_incomplete: while executing 'FUNCTION throwIf(notEquals(_subquery_3, 2) " +
            ":: 4, 'lwql_key_map_incomplete' :: 5) -> throwIf(...) UInt8 : 6'. ",
        ),
      );

      const thrown = await executor
        .execute({
          sql: "SELECT 1",
          projectIds: PROJECT_IDS,
          tenantCapability: TENANT_A_CAPABILITY,
          keyMapGuard: { projectIds: PROJECT_IDS },
        })
        .then(
          () => null,
          (error: { code?: string; httpStatus?: number; message?: string }) => error,
        );

      expect(thrown).toMatchObject({
        code: "lwql_unavailable",
        httpStatus: 503,
        message: KEY_MAP_INCOMPLETE_MESSAGE,
      });
    });

    it("is retryable, since a missing row lands with the next push", async () => {
      queryMock.mockRejectedValueOnce(
        new Error("Code: 395. DB::Exception: lwql_key_map_incomplete: while executing 'x'."),
      );

      const thrown = await executor
        .execute({
          sql: "SELECT 1",
          projectIds: PROJECT_IDS,
          tenantCapability: TENANT_A_CAPABILITY,
          keyMapGuard: { projectIds: PROJECT_IDS },
        })
        .then(
          () => null,
          (error: unknown) => error,
        );

      expect(thrown).toMatchObject({ code: "lwql_unavailable", retryable: true });
    });

    it("reaches a REST client as lwql_unavailable with message A, never a masked internal_error", async () => {
      queryMock.mockRejectedValueOnce(
        new Error("Code: 395. DB::Exception: lwql_key_map_incomplete: while executing 'x'."),
      );

      const thrown = await executor
        .execute({
          sql: "SELECT 1",
          projectIds: PROJECT_IDS,
          tenantCapability: TENANT_A_CAPABILITY,
          keyMapGuard: { projectIds: PROJECT_IDS },
        })
        .then(
          () => null,
          (error: unknown) => error,
        );
      const { status, body } = canonicalErrorFor(thrown);

      expect(status).toBe(503);
      expect(body.code).toBe("lwql_unavailable");
      expect(body.message).toBe(KEY_MAP_INCOMPLETE_MESSAGE);
      expect(JSON.stringify(body)).not.toContain("DB::Exception");
    });

    it("maps the raw HTTP text form of the same refusal too", async () => {
      queryMock.mockRejectedValueOnce(
        new Error("Code: 395. DB::Exception: lwql_key_map_incomplete: while executing 'x'."),
      );

      expect((await refusalOf("SELECT 1")).code).toBe("lwql_unavailable");
    });
  });

  describe("when a 395 names the check only in the text it echoes", () => {
    it("is not taken for the key-map check", async () => {
      queryMock.mockRejectedValueOnce(
        throwIfRaised(
          "Value passed to 'throwIf' function is non-zero: while executing " +
            "'FUNCTION throwIf(1, 'lwql_key_map_incomplete')'. ",
        ),
      );

      expect((await refusalOf("SELECT 1")).code).not.toBe("lwql_unavailable");
    });
  });

  describe("when the pushed route's server does not answer", () => {
    const refused = Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:8443"), {
      code: "ECONNREFUSED",
    });
    const guardedRun = () =>
      executor
        .execute({
          sql: "SELECT 1",
          projectIds: PROJECT_IDS,
          tenantCapability: TENANT_A_CAPABILITY,
          keyMapGuard: { projectIds: PROJECT_IDS },
        })
        .then(
          () => null,
          (error: unknown) => error,
        );

    /** @scenario "A run while the link is down is refused unavailable" */
    it("reaches a REST client as lwql_unavailable, not clickhouse_unavailable", async () => {
      queryMock.mockRejectedValueOnce(refused);

      const { status, body } = canonicalErrorFor(await guardedRun());

      expect(status).toBe(503);
      expect(body.code).toBe("lwql_unavailable");
    });

    it("tells the client a retry may clear it, since the link may come back", async () => {
      queryMock.mockRejectedValueOnce(refused);

      const { body } = canonicalErrorFor(await guardedRun());

      expect(body.retryable).toBe(true);
    });

    /** @scenario "A run while the link is down is refused unavailable" */
    it("refuses a proxy's 502 in front of it the same way", async () => {
      queryMock.mockRejectedValueOnce(Object.assign(new Error("Bad Gateway"), { statusCode: 502 }));

      expect(await guardedRun()).toMatchObject({ code: "lwql_unavailable" });
    });

    /** @scenario "A run while the link is down is refused unavailable" */
    it("refuses an unreachable host the same way", async () => {
      queryMock.mockRejectedValueOnce(
        Object.assign(new Error("connect EHOSTUNREACH 10.0.0.1:8443"), { code: "EHOSTUNREACH" }),
      );

      expect(await guardedRun()).toMatchObject({ code: "lwql_unavailable" });
    });

    /** @scenario "A run while the link is down is refused unavailable" */
    it("refuses the driver's request timeout the same way", async () => {
      queryMock.mockRejectedValueOnce(new Error("Timeout error."));

      expect(await guardedRun()).toMatchObject({ code: "lwql_unavailable" });
    });

    /** @scenario "A run while the link is down is refused unavailable" */
    it("keeps a fault in the statement its own refusal", async () => {
      queryMock.mockRejectedValueOnce(
        Object.assign(new Error("Code: 62. DB::Exception: Syntax error. (SYNTAX_ERROR)"), {
          code: "62",
          type: "SYNTAX_ERROR",
        }),
      );

      expect(await guardedRun()).toMatchObject({ code: "lwql_invalid_query" });
    });

    /** @scenario "Shared and postgres-mode runs are unchanged" */
    it("still refuses a run without the key-map guard as clickhouse_unavailable", async () => {
      queryMock.mockRejectedValueOnce(refused);

      expect((await refusalOf("SELECT 1")).code).toBe("clickhouse_unavailable");
    });
  });
});

describe("given the server refuses a statement for reading more bytes than its ceiling", () => {
  describe("when the refusal reaches the caller", () => {
    /** @scenario "A statement over the scan ceiling is refused with a coded, actionable error" */
    it("is query_scan_limit_exceeded, and its tips name the wide captured columns", async () => {
      queryMock.mockRejectedValueOnce(
        Object.assign(
          new Error(
            "Code: 307. DB::Exception: Limit for (total) bytes to read exceeded, max bytes: 27.94 GiB, current bytes: 27.95 GiB. (TOO_MANY_BYTES)",
          ),
          { code: "307", type: "TOO_MANY_BYTES" },
        ),
      );

      const refusal = await executor
        .execute({
          sql: "SELECT 1",
          projectIds: PROJECT_IDS,
          tenantCapability: TENANT_A_CAPABILITY,
        })
        .then(
          () => ({ code: "none", tips: [] as readonly string[] }),
          (error: { code?: string; tips?: readonly string[] }) => ({
            code: error.code,
            tips: error.tips ?? [],
          }),
        );

      expect(refusal.code).toBe("query_scan_limit_exceeded");
      expect(refusal.tips[0]).toMatch(/captured input or output/i);
    });
  });
});

describe("given the server fails a statement with POSTGRESQL_CONNECTION_FAILURE", () => {
  describe("when the refusal reaches the caller", () => {
    /** @scenario "A lost PostgreSQL connection is a named, retryable refusal" */
    it("refuses with lwql_source_unavailable, a retryable platform fault", async () => {
      queryMock.mockRejectedValueOnce(
        Object.assign(
          new Error(
            "Code: 614. DB::Exception: Try 2. Connection to `x` failed. (POSTGRESQL_CONNECTION_FAILURE)",
          ),
          { code: "614", type: "POSTGRESQL_CONNECTION_FAILURE" },
        ),
      );

      const refusal = await executor
        .execute({
          sql: "SELECT 1",
          projectIds: PROJECT_IDS,
          tenantCapability: TENANT_A_CAPABILITY,
        })
        .then(
          () => ({}),
          (error: { code?: string; fault?: string; httpStatus?: number; retryable?: boolean }) => ({
            code: error.code,
            fault: error.fault,
            httpStatus: error.httpStatus,
            retryable: error.retryable,
          }),
        );

      expect(refusal).toEqual({
        code: "lwql_source_unavailable",
        fault: "platform",
        httpStatus: 503,
        retryable: true,
      });
    });
  });
});

/** A 614 for a login at its limit, or for `reason`, as the driver raises it. */
const connectionFailure = (reason = 'FATAL:  too many connections for role "placed"') =>
  Object.assign(new Error(`Try 2. Connection to \`db:5432\` failed with error: ${reason}. `), {
    code: "614",
    type: "POSTGRESQL_CONNECTION_FAILURE",
  });

describe("given PostgreSQL refuses a connection for a statement", () => {
  /** Runs one statement with the pauses recorded instead of waited for. */
  const run = async ({ wake = () => {} }: { wake?: () => void } = {}) => {
    const pauses: number[] = [];
    const patient = ClickHouseLangWatchQLExecutorRepository.create({
      connection: {
        url: "http://clickhouse.invalid:8123",
        username: "lwql_reader",
        password: "unused",
        database: "analytics",
        tenantSetting: "custom_api_key_hash",
      },
      sleep: async (ms) => {
        pauses.push(ms);
        wake();
      },
    });
    const before = queryMock.mock.calls.length;
    const answer = await patient
      .execute({ sql: "SELECT 1", projectIds: PROJECT_IDS, tenantCapability: TENANT_A_CAPABILITY })
      .then(
        ({ rows }) => ({ rows }),
        (error: { code?: string; retryable?: boolean }) => ({
          code: error.code,
          retryable: error.retryable,
        }),
      );
    return { answer, pauses, sent: queryMock.mock.calls.length - before };
  };

  describe("when the login is at its connection limit for a moment", () => {
    /** @scenario "Only a refusal for the connection limit is sent again" */
    it("sends the statement again until it is answered", async () => {
      queryMock.mockRejectedValueOnce(connectionFailure());
      queryMock.mockRejectedValueOnce(connectionFailure());
      queryMock.mockResolvedValueOnce({ json: async () => ({ data: [{ n: 1 }], meta: [] }) });

      const { answer, sent } = await run();

      expect({ answer, sent }).toEqual({ answer: { rows: [{ n: 1 }] }, sent: 3 });
    });
  });

  describe("when the login stays at its connection limit", () => {
    /** @scenario "Only a refusal for the connection limit is sent again" */
    it("stops after its attempts, within its total time, and refuses as busy", async () => {
      queryMock.mockRejectedValue(connectionFailure());
      const { answer, pauses, sent } = await run();
      queryMock.mockReset();

      expect(answer).toEqual({ code: "lwql_busy", retryable: true });
      expect(sent).toBe(LWQL_CONNECTION_LIMIT_RETRY.attempts);
      expect(pauses).toHaveLength(sent - 1);
      expect(Math.max(...pauses)).toBeLessThanOrEqual(LWQL_CONNECTION_LIMIT_RETRY.longestPauseMs);
      expect(Math.min(...pauses)).toBeGreaterThanOrEqual(
        LWQL_CONNECTION_LIMIT_RETRY.firstPauseMs / 2,
      );
    });
  });

  describe("when the process wakes from a pause after the total time", () => {
    /** @scenario "Only a refusal for the connection limit is sent again" */
    it("refuses as busy and sends nothing more", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      queryMock.mockRejectedValueOnce(connectionFailure());
      const wake = () => vi.setSystemTime(Date.now() + LWQL_CONNECTION_LIMIT_RETRY.totalMs + 1);

      const { answer, sent } = await run({ wake }).finally(() => vi.useRealTimers());

      expect({ answer, sent }).toEqual({ answer: { code: "lwql_busy", retryable: true }, sent: 1 });
    });
  });

  describe("when it refuses for any other reason", () => {
    /** @scenario "Only a refusal for the connection limit is sent again" */
    it.each([
      ["a wrong password", 'FATAL:  password authentication failed for user "placed"'],
      ["every connection of the server in use", "FATAL:  sorry, too many clients already"],
      ["no server there", "Connection refused"],
    ])("reports %s after one attempt", async (_case, reason) => {
      queryMock.mockRejectedValueOnce(connectionFailure(reason));

      const { answer, pauses, sent } = await run();

      expect(answer).toEqual({ code: "lwql_source_unavailable", retryable: true });
      expect({ pauses, sent }).toEqual({ pauses: [], sent: 1 });
    });
  });
});

const STATEMENT_TIMEOUT = "ERROR:  canceling statement due to statement timeout";

/** ClickHouse's text for a PostgreSQL driver error, which names no `DB::Exception`. */
const postgresDriverText = (what: string) =>
  `std::exception. Code: 1001, type: pqxx::sql_error, e.what() = ${what}\n (version 25.10.2.65 (official build))`;

/** The response body the driver hands over whole when it finds no code in it. */
const failedJsonBody = ({ exception, data = [] }: { exception: string; data?: unknown[] }) =>
  JSON.stringify({ meta: [{ name: "n", type: "UInt64" }], data, rows: data.length, exception });

describe("given PostgreSQL cancels an engine table's read at its statement timeout", () => {
  describe("when the refusal reaches the caller", () => {
    /** @scenario "A read PostgreSQL cancels at its statement timeout is a named timeout" */
    it.each([
      [
        "a JSON body",
        failedJsonBody({
          exception: postgresDriverText(`Failure during '[END COPY]': ${STATEMENT_TIMEOUT}`),
        }),
      ],
      ["plain text", postgresDriverText(`Failure during '[END COPY]': ${STATEMENT_TIMEOUT}`)],
      ["plain text naming no step", postgresDriverText(STATEMENT_TIMEOUT)],
      [
        "text with a CONTEXT block",
        postgresDriverText(
          `Failure during '[END COPY]': ${STATEMENT_TIMEOUT}\n` +
            'CONTEXT:  while locking a row\nSQL function "f" statement 1',
        ),
      ],
      [
        "text naming no step, with a CONTEXT block",
        postgresDriverText(`${STATEMENT_TIMEOUT}\nCONTEXT:  parallel worker`),
      ],
    ])("refuses with query_timeout when the error arrives as %s", async (_shape, message) => {
      queryMock.mockRejectedValueOnce(new Error(message));

      expect(await refusalOf("SELECT count() AS n FROM analytics.prompt_versions")).toEqual({
        code: "query_timeout",
        fault: "platform",
        httpStatus: 504,
      });
    });
  });
});

describe("given a run that fails with another error", () => {
  const timeoutText = postgresDriverText(STATEMENT_TIMEOUT);

  describe("when the statement timeout's words are only quoted in it", () => {
    /** @scenario "Only PostgreSQL's own statement timeout is read as one" */
    it.each([
      [
        "a PostgreSQL error quoting a value",
        failedJsonBody({
          exception: postgresDriverText(
            `ERROR:  invalid input syntax for type integer: "${STATEMENT_TIMEOUT}"`,
          ),
        }),
      ],
      [
        "a PostgreSQL error quoting the query",
        postgresDriverText(
          `Failure during 'COPY (SELECT 1 WHERE 'x' = '${STATEMENT_TIMEOUT}') TO STDOUT': ERROR:  division by zero`,
        ),
      ],
      [
        "a PostgreSQL error quoting a query that also holds the version suffix",
        "std::exception. Code: 1001, type: pqxx::sql_error, e.what() = " +
          `Failure during 'COPY (SELECT 'x': ${STATEMENT_TIMEOUT} (version ') TO STDOUT': ` +
          "ERROR:  division by zero (version 25.10.2.65 (official build))",
      ],
      [
        "a PostgreSQL error quoting a value that also holds a CONTEXT block",
        postgresDriverText(
          "Failure during '[END COPY]': ERROR:  invalid input syntax for type integer: " +
            `"[x]': ${STATEMENT_TIMEOUT}\nCONTEXT:  parallel worker"\nCONTEXT:  parallel worker`,
        ),
      ],
      [
        "a PostgreSQL error quoting a query that also holds a CONTEXT block",
        postgresDriverText(
          `Failure during 'COPY (SELECT '[x]': ${STATEMENT_TIMEOUT}\nCONTEXT:  x') TO STDOUT': ` +
            "ERROR:  division by zero",
        ),
      ],
      [
        "a returned row",
        failedJsonBody({ exception: "Unrelated failure", data: [{ exception: timeoutText }] }),
      ],
      ["an unrelated error's text", `Unrelated failure near '${timeoutText}`],
      // Long enough that a pattern trying each split of the spaces runs past the test's time limit.
      [
        "a PostgreSQL error that goes on after a long run of spaces",
        "std::exception. Code: 1001, type: pqxx::sql_error, e.what() = " +
          `Failure during '[END COPY]': ${STATEMENT_TIMEOUT}${" ".repeat(200_000)}x`,
      ],
      [
        "a PostgreSQL error that goes on after a long run of line breaks",
        "std::exception. Code: 1001, type: pqxx::sql_error, e.what() = " +
          `Failure during '[END COPY]': ${STATEMENT_TIMEOUT}${"\n".repeat(200_000)}x`,
      ],
    ])("does not refuse %s with query_timeout", async (_shape, message) => {
      queryMock.mockRejectedValueOnce(new Error(message));

      const refusal = await refusalOf(`SELECT '${STATEMENT_TIMEOUT}' AS n FROM analytics.prompts`);

      expect(refusal).toEqual({ code: undefined, fault: undefined, httpStatus: undefined });
    });

    /** @scenario "Only PostgreSQL's own statement timeout is read as one" */
    it("keeps the refusal of a coded error that quotes them", async () => {
      queryMock.mockRejectedValueOnce(
        Object.assign(new Error(`Syntax error: failed at '${timeoutText}'`), {
          code: "62",
          type: "SYNTAX_ERROR",
        }),
      );

      expect((await refusalOf("SELECT 1")).code).toBe("lwql_invalid_query");
    });
  });

  describe("when PostgreSQL fails the read for another reason", () => {
    /** @scenario "Only PostgreSQL's own statement timeout is read as one" */
    it.each([
      "ERROR:  canceling statement due to user request",
      "ERROR:  canceling statement due to lock timeout",
      "ERROR:  permission denied for view lwql_prompts",
    ])("passes %s through untranslated, as before", async (what) => {
      const message = failedJsonBody({
        exception: postgresDriverText(`Failure during '[END COPY]': ${what}`),
      });
      queryMock.mockRejectedValueOnce(new Error(message));

      const thrown = await executor
        .execute({
          sql: "SELECT 1",
          projectIds: PROJECT_IDS,
          tenantCapability: TENANT_A_CAPABILITY,
        })
        .catch((error: unknown) => error);

      expect(thrown).toMatchObject({ name: "Error", message });
      expect(thrown).not.toHaveProperty("code");
    });
  });
});
