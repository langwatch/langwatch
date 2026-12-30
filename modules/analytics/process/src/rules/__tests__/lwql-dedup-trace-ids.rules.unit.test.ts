/**
 * @vitest-environment node
 * A pass's statement is sent to its view's trace-ids twin only when cutting the view by trace
 * cannot change the rows of the traces the pass reads; which views get a twin, and its shape.
 * @see specs/lwql/dedup-trace-ids.feature
 * @see modules/analytics/adrs/006-stock-widget-views-latest-in-order.md
 */
import { describe, expect, it } from "vitest";

import {
  LangWatchQLViewStatementsService,
  SHIPPED_LWQL_DEDUP,
} from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { LangWatchQLViewTwinStatementsService } from "../../features/provisioning/services/langwatch-ql-view-twin-statements.service.ts";
import { LangWatchQLAccessModelDefinitionService } from "../../services/langwatch-ql-access-model-definition.service.ts";
import type { LangWatchQLNames } from "../../services/langwatch-ql-access-model.service.ts";
import {
  refusalNamesTwin,
  restrictLangWatchQLToTraceIds,
  traceIdsViewNames,
} from "../lwql-dedup-trace-ids.rules.ts";
import { LWQL_VIEW_CATALOG, pickLwqlViewByName } from "../lwql-view-catalog.rules.ts";

const IDS = "{lwql_pass_trace_ids:Array(String)}";
const TWIN = `traces__ids(lwql_trace_ids = ${IDS})`;

const NAMES: LangWatchQLNames = {
  database: "lwql",
  restrictedUser: "lwql_reader",
  settingsProfile: "lwql_profile",
  keyMapTable: "lwql_key_map",
  tenantSetting: "custom_lwql_key",
};

const send = (sql: string) =>
  restrictLangWatchQLToTraceIds({ sql, database: "lwql", views: LWQL_VIEW_CATALOG, traceIds: IDS })
    .sql;

const viewStatements = LangWatchQLViewStatementsService.create();
const twinStatements = LangWatchQLViewTwinStatementsService.create();

function render(name: string) {
  const view = pickLwqlViewByName(name);
  if (!view) throw new Error(`${name} is not in the catalog`);
  const statement = { names: NAMES, sourceDatabase: "app", view, dedup: SHIPPED_LWQL_DEDUP };
  return {
    view: viewStatements.viewStatement(statement),
    twins: twinStatements.traceIdsViewStatements(statement),
  };
}

describe("given the shipped catalogue", () => {
  describe("when its trace-ids twins are listed", () => {
    /** @scenario "A latest-in-order view keyed by trace gets a trace-ids twin cut before LIMIT 1 BY" */
    it("names one per latest-in-order view keyed by TraceId or cut by the keys on it", () => {
      expect(traceIdsViewNames(LWQL_VIEW_CATALOG)).toEqual([
        "traces__ids",
        "evaluations__ids",
        "trace_metrics__ids",
        "simulation_trace_metrics__ids",
      ]);
    });
  });

  describe("when the traces twin is rendered", () => {
    /** @scenario "A latest-in-order view keyed by trace gets a trace-ids twin cut before LIMIT 1 BY" */
    it("is the view with the trace cut read before ORDER BY and LIMIT 1 BY, and nothing else", () => {
      const { view, twins } = render("traces");

      expect(twins).toHaveLength(1);
      const [twin = ""] = twins;
      expect(twin).toMatch(/^CREATE OR REPLACE VIEW lwql\.traces__ids\n/);
      expect(twin).toContain(
        "  FROM app.trace_summaries\n" +
          "  WHERE `TraceId` IN ({lwql_trace_ids:Array(String)})\n" +
          "  ORDER BY ",
      );
      expect(
        twin
          .replace("traces__ids", "traces")
          .replace("  WHERE `TraceId` IN ({lwql_trace_ids:Array(String)})\n", ""),
      ).toBe(view);
    });

    /** @scenario "A latest-in-order view keyed by trace gets a trace-ids twin cut before LIMIT 1 BY" */
    it("gives no twin to a view a caller's filter already reaches, or one not keyed by trace", () => {
      expect(render("spans").twins).toEqual([]);
      expect(render("simulations").twins).toEqual([]);
    });
  });

  describe("when the access model is built", () => {
    /** @scenario "Each trace-ids twin is granted to the restricted identity" */
    it("grants SELECT on each twin, beside its view", () => {
      const definition = LangWatchQLAccessModelDefinitionService.create().build({
        names: NAMES,
        passwordSha256Hex: "a".repeat(64),
        namedCollection: {
          collection: "lwql_postgres",
          host: "pg.internal",
          port: 5432,
          database: "app",
          user: "lwql_ro",
          password: "reader-secret",
        },
        sourceDatabase: "app",
      });
      const ddl = LangWatchQLAccessModelDefinitionService.create().renderDdl(definition);

      const grant = ddl.find((statement) => statement.startsWith("GRANT ")) ?? "";
      expect(grant).toMatch(/\n {2}TO lwql_reader WITH REPLACE OPTION$/);
      for (const twin of traceIdsViewNames(LWQL_VIEW_CATALOG)) {
        expect(grant).toMatch(new RegExp(`(GRANT |\\n {2})SELECT ON lwql\\.${twin}(,|\\n)`));
      }
    });
  });
});

describe("given a pass statement over a twin-able view", () => {
  const REWRITTEN: readonly (readonly [string, string, string])[] = [
    [
      "a bare view, which keeps its name as the alias",
      "SELECT TraceId, OccurredAt FROM traces WHERE OccurredAt >= now() - INTERVAL 7 DAY",
      `SELECT TraceId, OccurredAt FROM ${TWIN} AS traces WHERE OccurredAt >= now() - INTERVAL 7 DAY`,
    ],
    [
      "a database-qualified view with no longer reference",
      "SELECT TraceId, Attributes['gen_ai.conversation.id'] AS ThreadId FROM lwql.traces ORDER BY TraceId",
      `SELECT TraceId, Attributes['gen_ai.conversation.id'] AS ThreadId FROM lwql.${TWIN} AS traces ORDER BY TraceId`,
    ],
    [
      "an aliased view, its trace column qualified",
      "SELECT t.TraceId, eval(t.TraceName, 'ok?') AS ok FROM traces AS t",
      `SELECT t.TraceId, eval(t.TraceName, 'ok?') AS ok FROM ${TWIN} AS t`,
    ],
    [
      "a star projection",
      "SELECT * FROM trace_metrics WHERE TotalCost > 0",
      `SELECT * FROM trace_metrics__ids(lwql_trace_ids = ${IDS}) AS trace_metrics WHERE TotalCost > 0`,
    ],
  ];

  describe("when its rows are the view's rows, one each, with the view's own TraceId", () => {
    /** @scenario "A pass statement the cut cannot change reads the trace-ids twin" */
    it.each(REWRITTEN)("reads the twin for %s", (_shape, sql, expected) => {
      expect(send(sql)).toBe(expected);
    });
  });

  const SUBQUERIES_CUT: readonly (readonly [string, string, string])[] = [
    [
      "a spans subquery, which has no twin and gains the trace condition",
      "SELECT TraceId FROM traces WHERE TraceId IN (SELECT TraceId FROM spans WHERE SpanName = 'refund')",
      `SELECT TraceId FROM ${TWIN} AS traces WHERE TraceId IN (SELECT TraceId FROM spans WHERE TraceId IN (${IDS}) AND (SpanName = 'refund'))`,
    ],
    [
      "an evaluations subquery, read through its twin",
      "SELECT TraceId FROM traces WHERE TraceId IN (SELECT TraceId FROM lwql.evaluations WHERE EvaluatorId = 'e1' AND Passed = 0)",
      `SELECT TraceId FROM ${TWIN} AS traces WHERE TraceId IN (SELECT TraceId FROM lwql.evaluations__ids(lwql_trace_ids = ${IDS}) AS evaluations WHERE TraceId IN (${IDS}) AND (EvaluatorId = 'e1' AND Passed = 0))`,
    ],
    [
      "a traces subquery under NOT IN beside another condition",
      "SELECT TraceId FROM traces WHERE SpanCount > 1 AND TraceId NOT IN (SELECT TraceId FROM traces WHERE SpanCount > 3)",
      `SELECT TraceId FROM ${TWIN} AS traces WHERE SpanCount > 1 AND TraceId NOT IN (SELECT TraceId FROM ${TWIN} AS traces WHERE TraceId IN (${IDS}) AND (SpanCount > 3))`,
    ],
    [
      "a subquery under OR, through the outer alias",
      "SELECT t.TraceId FROM traces AS t WHERE t.SpanCount > 9 OR t.TraceId IN (SELECT TraceId FROM spans WHERE SpanKind = 3 OR SpanName = 'a')",
      `SELECT t.TraceId FROM ${TWIN} AS t WHERE t.SpanCount > 9 OR t.TraceId IN (SELECT TraceId FROM spans WHERE TraceId IN (${IDS}) AND (SpanKind = 3 OR SpanName = 'a'))`,
    ],
  ];

  describe("when its WHERE keeps traces by a subquery of trace ids", () => {
    /** @scenario "A trace subquery in a pass statement is cut to the pass's traces" */
    it.each(SUBQUERIES_CUT)("cuts %s", (_shape, sql, expected) => {
      expect(send(sql)).toBe(expected);
    });

    /** @scenario "A trace subquery in a pass statement is cut to the pass's traces" */
    it("names every twin the statement reads", () => {
      const sql =
        "SELECT TraceId FROM traces WHERE TraceId IN (SELECT TraceId FROM evaluations WHERE Passed = 0)";
      expect(
        restrictLangWatchQLToTraceIds({
          sql,
          database: "lwql",
          views: LWQL_VIEW_CATALOG,
          traceIds: IDS,
        }).twins,
      ).toEqual(["lwql.traces__ids", "lwql.evaluations__ids"]);
    });
  });

  const WINDOW = "(TenantId = 'p1' AND OccurredAt >= fromUnixTimestamp64Milli(toInt64(5)))";
  const WITHHELD =
    "REPLACE(mapFilter((k, v) -> NOT match(k, '^(?:acme)(?:\\\\.|$)'), Attributes) AS Attributes)";
  const WINDOWED: readonly (readonly [string, string, string])[] = [
    [
      "a bare view",
      `SELECT TraceId, CapturedInput AS input FROM (SELECT * FROM traces WHERE ${WINDOW}) AS traces WHERE SpanCount > 1`,
      `SELECT TraceId, CapturedInput AS input FROM (SELECT * FROM ${TWIN} AS traces WHERE ${WINDOW}) AS traces WHERE SpanCount > 1`,
    ],
    [
      "an aliased view",
      `SELECT t.TraceId FROM (SELECT * FROM traces WHERE ${WINDOW}) AS t`,
      `SELECT t.TraceId FROM (SELECT * FROM ${TWIN} AS traces WHERE ${WINDOW}) AS t`,
    ],
    [
      "a view read without its restricted attributes",
      `SELECT TraceId, Attributes FROM (SELECT * ${WITHHELD} FROM traces WHERE ${WINDOW}) AS traces`,
      `SELECT TraceId, Attributes FROM (SELECT * ${WITHHELD} FROM ${TWIN} AS traces WHERE ${WINDOW}) AS traces`,
    ],
    [
      "an aliased view read whole without its restricted attributes",
      `SELECT t.TraceId, t.Attributes FROM (SELECT * ${WITHHELD} FROM traces) AS t`,
      `SELECT t.TraceId, t.Attributes FROM (SELECT * ${WITHHELD} FROM ${TWIN} AS traces) AS t`,
    ],
    [
      "a database-qualified view",
      `SELECT TraceId FROM (SELECT * FROM lwql.traces WHERE ${WINDOW}) AS traces`,
      `SELECT TraceId FROM (SELECT * FROM lwql.${TWIN} AS traces WHERE ${WINDOW}) AS traces`,
    ],
    [
      "a trace subquery whose view is inside a window too",
      `SELECT TraceId FROM (SELECT * FROM traces WHERE ${WINDOW}) AS traces WHERE TraceId IN (SELECT TraceId FROM (SELECT * FROM spans WHERE ${WINDOW}) AS spans WHERE SpanName = 'refund')`,
      `SELECT TraceId FROM (SELECT * FROM ${TWIN} AS traces WHERE ${WINDOW}) AS traces WHERE TraceId IN (SELECT TraceId FROM (SELECT * FROM spans WHERE ${WINDOW}) AS spans WHERE TraceId IN (${IDS}) AND (SpanName = 'refund'))`,
    ],
    [
      "a trace subquery over the same view, inside its own window",
      `SELECT TraceId FROM (SELECT * FROM traces WHERE ${WINDOW}) AS traces WHERE TraceId IN (SELECT TraceId FROM (SELECT * FROM traces WHERE ${WINDOW}) AS traces WHERE SpanCount > 3)`,
      `SELECT TraceId FROM (SELECT * FROM ${TWIN} AS traces WHERE ${WINDOW}) AS traces WHERE TraceId IN (SELECT TraceId FROM (SELECT * FROM ${TWIN} AS traces WHERE ${WINDOW}) AS traces WHERE TraceId IN (${IDS}) AND (SpanCount > 3))`,
    ],
  ];

  describe("when a time window is around its view", () => {
    /** @scenario "A windowed pass reads the trace-ids twin inside its window" */
    it.each(WINDOWED)("reads the twin inside the window for %s", (_shape, sql, expected) => {
      expect(send(sql)).toBe(expected);
    });

    /** @scenario "A windowed pass reads the trace-ids twin inside its window" */
    it.each([
      "SELECT * FROM traces",
      "SELECT TraceId FROM traces WHERE SpanCount > 1",
      "SELECT * REPLACE ('fixed' AS TraceId) FROM traces",
      "SELECT * REPLACE ('fixed' AS TraceId) FROM traces WHERE SpanCount > 1",
      "SELECT * EXCEPT (TraceId) FROM traces WHERE SpanCount > 1",
      "SELECT * FROM traces WHERE SpanCount > 1 ORDER BY OccurredAt",
      "SELECT * FROM traces WHERE SpanCount > 1 LIMIT 5",
      "SELECT * FROM traces LIMIT 1 BY TraceName",
      "SELECT * FROM traces AS t WHERE t.SpanCount > 1",
      "SELECT * FROM traces JOIN trace_metrics ON traces.TraceId = trace_metrics.TraceId",
      "SELECT * FROM (SELECT * FROM traces WHERE SpanCount > 1) AS traces WHERE SpanCount > 1",
      "SELECT * FROM traces UNION ALL SELECT * FROM traces",
    ])("leaves a FROM subquery that is no window as written: %s", (subquery) => {
      const sql = `SELECT TraceId FROM (${subquery}) AS traces`;
      expect(send(sql)).toBe(sql);
    });
  });

  const SUBQUERIES_AS_WRITTEN: readonly (readonly [string, string])[] = [
    ["one that groups", "SELECT TraceId FROM spans WHERE SpanName = 'a' GROUP BY TraceId"],
    ["one with a LIMIT", "SELECT TraceId FROM spans WHERE SpanName = 'a' LIMIT 5"],
    ["one with no WHERE", "SELECT TraceId FROM spans"],
    [
      "one that joins",
      "SELECT s.TraceId FROM spans AS s JOIN traces AS t ON s.TraceId = t.TraceId WHERE s.SpanName = 'a'",
    ],
  ];

  describe("when its trace subquery could change under the cut", () => {
    /** @scenario "A trace subquery in a pass statement is cut to the pass's traces" */
    it.each(SUBQUERIES_AS_WRITTEN)("leaves %s as written", (_shape, subquery) => {
      const sql = `SELECT TraceId FROM traces WHERE TraceId IN (${subquery})`;
      const cut = send(sql);
      const outer = `SELECT TraceId FROM ${TWIN} AS traces WHERE TraceId IN (`;
      expect(cut.startsWith(outer)).toBe(true);
      expect(cut.slice(outer.length, -1)).toBe(subquery);
    });

    /** @scenario "A trace subquery in a pass statement is cut to the pass's traces" */
    it("reads a subquery's WITH of a view's name as that WITH, never as the view's twin", () => {
      const cte = "WITH evaluations AS (SELECT * FROM spans WHERE SpanName = 'refund')";
      const subquery = "SELECT TraceId FROM evaluations WHERE DurationMs > 1";
      for (const from of ["traces", `(SELECT * FROM traces WHERE ${WINDOW}) AS traces`]) {
        const cut = send(`${cte} SELECT TraceId FROM ${from} WHERE TraceId IN (${subquery})`);
        expect(cut).toContain(TWIN);
        expect(cut).not.toContain("evaluations__ids");
        expect(cut).toContain(
          `(SELECT TraceId FROM evaluations WHERE TraceId IN (${IDS}) AND (DurationMs > 1))`,
        );
      }
    });

    /** @scenario "A trace subquery in a pass statement is cut to the pass's traces" */
    it("leaves a subquery whose left side is not the outer trace as written", () => {
      const sql =
        "SELECT TraceId FROM traces WHERE TraceName IN (SELECT TraceId FROM spans WHERE SpanName = 'a')";
      expect(send(sql)).toBe(
        `SELECT TraceId FROM ${TWIN} AS traces WHERE TraceName IN (SELECT TraceId FROM spans WHERE SpanName = 'a')`,
      );
    });

    /** @scenario "A trace subquery in a pass statement is cut to the pass's traces" */
    it("leaves a subquery inside a lambda, whose TraceId is the lambda's own, as written", () => {
      const subquery = "SELECT s.TraceId FROM spans AS s WHERE s.SpanName = 'refund'";
      const sql = `SELECT TraceId FROM traces WHERE arrayExists(TraceId -> TraceId IN (${subquery}), Models)`;
      const cut = send(sql);
      expect(cut).toContain(`(${subquery})`);
      expect(cut).not.toContain("spans__ids");
    });
  });

  const AS_WRITTEN: readonly (readonly [string, string])[] = [
    ["a GROUP BY", "SELECT TraceId, count() AS n FROM traces GROUP BY TraceId"],
    ["an aggregate with no GROUP BY", "SELECT any(TraceId) AS TraceId FROM traces"],
    ["a HAVING", "SELECT TraceId FROM traces GROUP BY TraceId HAVING count() > 1"],
    [
      "a window function",
      "SELECT TraceId, row_number() OVER (ORDER BY OccurredAt) AS n FROM traces",
    ],
    ["a LIMIT", "SELECT TraceId FROM traces ORDER BY OccurredAt LIMIT 10"],
    ["a LIMIT BY", "SELECT TraceId FROM traces ORDER BY TraceId LIMIT 1 BY TraceName"],
    ["a DISTINCT", "SELECT DISTINCT TraceId FROM traces"],
    [
      "a JOIN",
      "SELECT t.TraceId FROM traces AS t INNER JOIN trace_metrics AS m ON t.TraceId = m.TraceId",
    ],
    ["an ARRAY JOIN", "SELECT TraceId, model FROM traces ARRAY JOIN Models AS model"],
    ["a UNION", "SELECT TraceId FROM traces UNION ALL SELECT TraceId FROM traces"],
    ["a renamed TraceId", "SELECT TraceName AS TraceId FROM traces"],
    ["a second column named TraceId", "SELECT TraceId, TraceName AS TraceId FROM traces"],
    ["no TraceId projected", "SELECT TraceName FROM traces"],
    [
      "a WITH of the view's name",
      "WITH traces AS (SELECT * FROM lwql.traces) SELECT TraceId FROM traces",
    ],
    ["a three-part column", "SELECT lwql.traces.TraceId FROM lwql.traces"],
    ["a view with no twin", "SELECT TraceId FROM spans"],
    ["a view a caller's filter already reaches", "SELECT TraceId FROM spans"],
    ["a FROM subquery", "SELECT TraceId FROM (SELECT TraceId FROM traces) AS s"],
    ["a statement that does not parse", "SELECT TraceId FROM traces WHERE ("],
    [
      "a COLUMNS transformer",
      "SELECT COLUMNS(TraceId) REPLACE ('fixed' AS TraceId), TraceId FROM traces",
    ],
    ["a star REPLACE", "SELECT * REPLACE ('fixed' AS TraceId) FROM traces"],
    ["a star APPLY", "SELECT * APPLY (toString) FROM traces"],
    ["a star EXCEPT", "SELECT * EXCEPT (TraceName) FROM traces"],
    ["a qualified star", "SELECT traces.* FROM traces"],
    [
      "the view name beside its alias",
      "SELECT t.TraceId, traces.TraceName AS ThreadId FROM traces AS t",
    ],
    [
      "the database-qualified view name beside its alias",
      "SELECT t.TraceId, lwql.traces.TraceName AS ThreadId FROM lwql.traces AS t",
    ],
    [
      "a subcolumn path from the view name beside its alias",
      "SELECT t.TraceId, traces.Models.size0 AS n FROM traces AS t",
    ],
    [
      "a subcolumn path from the database-qualified view name beside its alias",
      "SELECT t.TraceId, lwql.traces.Models.size0 AS n FROM lwql.traces AS t",
    ],
  ];

  describe("when cutting the view could change a row the pass reads", () => {
    /** @scenario "A pass statement the cut could change reads the view as written" */
    it.each(AS_WRITTEN)("sends %s as written", (_shape, sql) => {
      expect(send(sql)).toBe(sql);
    });
  });
});

describe("given a ClickHouse refusal of a pass's twin read", () => {
  const TWIN_NAMED: readonly (readonly [string, boolean])[] = [
    [
      "Code: 46. DB::Exception: Unknown table function `analytics.traces__ids`. (UNKNOWN_FUNCTION)",
      true,
    ],
    ["Code: 46. DB::Exception: Unknown table function `analytics`.`traces__ids`.", true],
    ["Code: 60. DB::Exception: Table traces__ids doesn't exist. (UNKNOWN_TABLE)", true],
    [
      "Code: 497. DB::Exception: u: Not enough privileges. To execute this query, it's necessary " +
        "to have the grant SELECT(TraceId) ON analytics.traces__ids. (ACCESS_DENIED)",
      true,
    ],
    ["Code: 46. DB::Exception: Unknown table function `traces__ids_stage.evaluations`.", false],
    [
      "Code: 60. DB::Exception: Unknown table expression identifier 'analytics.traces__ids_stage'",
      false,
    ],
    ["Code: 60. DB::Exception: Table other.traces__ids does not exist. (UNKNOWN_TABLE)", false],
    [
      "Code: 81. DB::Exception: Database traces__ids_stage does not exist. (UNKNOWN_DATABASE)",
      false,
    ],
    [
      "Code: 60. DB::Exception: Unknown table expression identifier 'analytics.evaluations' " +
        "in scope SELECT * FROM analytics.traces__ids(lwql_trace_ids = ['t1'])",
      false,
    ],
  ];

  describe("when it names a relation", () => {
    /** @scenario "A pass reads its view as written while the trace-ids twin is not readable" */
    it.each(TWIN_NAMED)("tells whether %s names the twin", (message, names) => {
      expect(refusalNamesTwin({ message, twin: "analytics.traces__ids" })).toBe(names);
    });
  });
});
