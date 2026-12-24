/**
 * @vitest-environment node
 * A read bounded below on a view's floor column is sent to the floored view, and only then.
 * @see specs/lwql/dedup-floor.feature
 * @see modules/analytics/adrs/005-evaluation-metrics-dedup-floor.md
 * @see modules/analytics/adrs/006-stock-widget-views-latest-in-order.md
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { LangWatchQLViewDedupService } from "../../features/provisioning/services/langwatch-ql-view-dedup.service.ts";
import { SHIPPED_LWQL_DEDUP } from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { LangWatchQLViewTwinStatementsService } from "../../features/provisioning/services/langwatch-ql-view-twin-statements.service.ts";
import type { LangWatchQLNames } from "../../services/langwatch-ql-access-model.service.ts";
import { LangWatchQLCatalogShapesService } from "../../services/langwatch-ql-catalog-shapes.service.ts";
import {
  floorLangWatchQLDedup,
  flooredViewNames,
  isFloorable,
  keyedFloorFlagsNamed,
} from "../lwql-dedup-floor.rules.ts";
import { LWQL_VIEW_CATALOG } from "../lwql-view-catalog.rules.ts";
import {
  type LangWatchQLKeyedFloorFlag,
  LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG,
} from "../lwql-view-dedup-shape.rules.ts";

const START = "{dashboard_context_period_start:DateTime}";
const END = "{dashboard_context_period_end:DateTime}";

/** The twin's argument for `bound`: moved into server-local time, which the parameter reads. */
const floorOf = (bound: string) => `toTimeZone(toDateTime64((${bound}), 3), timezone())`;

const send = (sql: string) =>
  floorLangWatchQLDedup({ sql, database: "lwql", views: LWQL_VIEW_CATALOG });

const stock = new Map(
  (
    JSON.parse(
      readFileSync(
        fileURLToPath(
          new URL(
            "../../langwatch-ql/__tests__/fixtures/stock-widget-queries.json",
            import.meta.url,
          ),
        ),
        "utf8",
      ),
    ) as { label: string; sql: string }[]
  ).map((query) => [query.label, query.sql]),
);

describe("given a statement that reads evaluation_metrics", () => {
  describe("when it is bounded below on OccurredAt itself", () => {
    /** @scenario "A read bounded below on OccurredAt deduplicates only from that bound" */
    it("reads the floored view from that bound, under the name it was written with", () => {
      expect(
        send(
          `SELECT TraceId FROM evaluation_metrics WHERE OccurredAt >= ${START} AND OccurredAt < ${END}`,
        ),
      ).toBe(
        `SELECT TraceId FROM evaluation_metrics__floor(lwql_floor = ${floorOf(START)}) AS evaluation_metrics ` +
          `WHERE OccurredAt >= ${START} AND OccurredAt < ${END}`,
      );
    });

    /** @scenario "A read bounded below on OccurredAt deduplicates only from that bound" */
    it("keeps an alias and a database, and reads a bound written on either side", () => {
      expect(
        send(`SELECT e.TraceId FROM lwql.evaluation_metrics AS e WHERE ${START} <= e.OccurredAt`),
      ).toBe(
        `SELECT e.TraceId FROM lwql.evaluation_metrics__floor(lwql_floor = ${floorOf(START)}) AS e ` +
          `WHERE ${START} <= e.OccurredAt`,
      );
    });

    /** @scenario "A read bounded below on OccurredAt deduplicates only from that bound" */
    it("floors a database-qualified read with no alias, keeping its name as the alias", () => {
      expect(send(`SELECT TraceId FROM lwql.evaluation_metrics WHERE OccurredAt >= ${START}`)).toBe(
        `SELECT TraceId FROM lwql.evaluation_metrics__floor(lwql_floor = ${floorOf(START)}) ` +
          `AS evaluation_metrics WHERE OccurredAt >= ${START}`,
      );
    });

    /** @scenario "A read bounded below on OccurredAt deduplicates only from that bound" */
    it("leaves a no-alias read whose columns are written as database.view.column", () => {
      const sql =
        `SELECT lwql.evaluation_metrics.TraceId FROM lwql.evaluation_metrics ` +
        `WHERE OccurredAt >= ${START}`;

      expect(send(sql)).toBe(sql);
    });

    /** @scenario "A read bounded below on OccurredAt deduplicates only from that bound" */
    it("floors each reference by its own bound", () => {
      const sent = send(
        `SELECT TraceId FROM evaluation_metrics WHERE OccurredAt >= ${START} ` +
          `AND TraceId IN (SELECT TraceId FROM evaluation_metrics WHERE OccurredAt > subtractDays(${START}, 7))`,
      );

      expect(sent).toContain(`evaluation_metrics__floor(lwql_floor = ${floorOf(START)})`);
      expect(sent).toContain(
        `evaluation_metrics__floor(lwql_floor = ${floorOf(`subtractDays(${START}, 7)`)})`,
      );
    });

    /** @scenario "A read bounded below on OccurredAt deduplicates only from that bound" */
    it("floors a table whose alias a FROM subquery around it reuses", () => {
      const sent = send(
        `SELECT e.TraceId FROM (SELECT e.TraceId AS TraceId FROM evaluation_metrics AS e ` +
          `WHERE e.OccurredAt >= ${START}) AS e`,
      );

      expect(sent).toContain(`evaluation_metrics__floor(lwql_floor = ${floorOf(START)}) AS e`);
    });

    /** @scenario "A bound in another time zone floors from the same instant" */
    it("moves a bound written in another zone into the server's zone", () => {
      const bound = "toDateTime('2024-06-01 08:00:00','Asia/Tokyo')";

      expect(send(`SELECT TraceId FROM evaluation_metrics WHERE OccurredAt >= ${bound}`)).toBe(
        `SELECT TraceId FROM evaluation_metrics__floor(lwql_floor = ${floorOf(bound)}) ` +
          `AS evaluation_metrics WHERE OccurredAt >= ${bound}`,
      );
    });

    /** @scenario "Of several lower bounds on the floor column, the twin reads from the latest" */
    it("floors from the later of two bounds, whichever comes first", () => {
      const year = "now() - INTERVAL 1 YEAR";
      const month = "now() - INTERVAL 1 MONTH";
      const floor = (first: string, second: string) =>
        `evaluation_metrics__floor(lwql_floor = greatest(${floorOf(first)}, ${floorOf(second)}))`;

      expect(
        send(
          `SELECT 1 FROM evaluation_metrics WHERE OccurredAt >= ${year} AND OccurredAt > ${month}`,
        ),
      ).toContain(floor(year, month));
      expect(
        send(
          `SELECT 1 FROM evaluation_metrics WHERE OccurredAt > ${month} AND OccurredAt >= ${year}`,
        ),
      ).toContain(floor(month, year));
    });

    /** @scenario "A read bounded below on OccurredAt deduplicates only from that bound" */
    it.each([
      ["date arithmetic with an INTERVAL", `${START} - INTERVAL 7 DAY`],
      ["now()", "now()"],
      ["today() as a DateTime", "toDateTime(today())"],
      ["a literal", "'2024-06-01 00:00:00'"],
      ["addDays over a cast", "addDays(CAST('2024-06-01' AS DateTime), 1)"],
    ])("floors a bound of %s, wrapped whole", (_case, bound) => {
      expect(send(`SELECT 1 FROM evaluation_metrics WHERE OccurredAt >= ${bound}`)).toContain(
        `evaluation_metrics__floor(lwql_floor = ${floorOf(bound)})`,
      );
    });

    /** @scenario "A WITH name stands in for a view only when written in the same letter case" */
    it("floors a read of the view beside a WITH name differing from it only in case", () => {
      const read = `SELECT count() FROM evaluation_metrics WHERE OccurredAt >= ${START}`;

      expect(send(`WITH EVALUATION_METRICS AS (SELECT 1 AS n) ${read}`)).toBe(
        `WITH EVALUATION_METRICS AS (SELECT 1 AS n) SELECT count() FROM ` +
          `evaluation_metrics__floor(lwql_floor = ${floorOf(START)}) AS evaluation_metrics ` +
          `WHERE OccurredAt >= ${START}`,
      );
    });

    /** @scenario "A read bounded below on OccurredAt deduplicates only from that bound" */
    it("floors the evaluation reads of the attribution stock queries", () => {
      for (const [label, view] of [
        ["att-table/passRates", "trace_evaluation_metrics"],
        ["att-change/units", "trace_evaluation_metrics"],
        ["ck-attention/agreement", "trace_evaluation_checks"],
      ] as const) {
        const sent = send(stock.get(label) ?? "");
        expect(sent, label).toContain(`${view}__floor(lwql_floor = `);
        expect(sent, label).not.toMatch(new RegExp(`FROM ${view}\\s`));
      }
    });
  });

  describe("when it is bounded on another time column", () => {
    /** @scenario "A read bounded on another column keeps the whole-history dedup" */
    it("is sent as written", () => {
      const sql = `SELECT TraceId FROM evaluation_metrics WHERE UpdatedAt >= ${START}`;

      expect(send(sql)).toBe(sql);
    });
  });

  describe("when it has no window", () => {
    /** @scenario "A read with no window keeps the whole-history dedup" */
    it("is sent as written", () => {
      const sql = "SELECT TraceId FROM evaluation_metrics WHERE Passed IS NOT NULL";

      expect(send(sql)).toBe(sql);
    });
  });

  describe("when its bound cannot filter the view's rows before the statement reads them", () => {
    /** @scenario "A bound that cannot filter the view first is not pushed" */
    it.each([
      ["an upper bound only", `SELECT 1 FROM evaluation_metrics WHERE OccurredAt < ${END}`],
      [
        "a bound inside an OR",
        `SELECT 1 FROM evaluation_metrics WHERE OccurredAt >= ${START} OR Passed = 1`,
      ],
      [
        "a bound that reads a column",
        "SELECT 1 FROM evaluation_metrics WHERE OccurredAt >= CreatedAt",
      ],
      [
        "a select alias that shadows the column",
        `SELECT now() AS OccurredAt FROM evaluation_metrics WHERE OccurredAt >= ${START}`,
      ],
      [
        "a select alias that shadows the table's alias",
        `SELECT now() AS e FROM evaluation_metrics AS e WHERE e.OccurredAt >= ${START}`,
      ],
      [
        "a select alias that shadows the table's name",
        `SELECT tuple(1) AS evaluation_metrics FROM evaluation_metrics ` +
          `WHERE evaluation_metrics.OccurredAt >= ${START}`,
      ],
      ["a NULL bound", "SELECT 1 FROM evaluation_metrics WHERE OccurredAt >= NULL"],
      [
        "a bound that calls a non-constant function",
        "SELECT 1 FROM evaluation_metrics WHERE OccurredAt >= fromUnixTimestamp(rand())",
      ],
      [
        "a bound that calls a function outside the allow-list",
        `SELECT 1 FROM evaluation_metrics WHERE OccurredAt >= toDateTime(randomString(4))`,
      ],
      [
        "a dateDiff over a column",
        "SELECT 1 FROM evaluation_metrics " +
          "WHERE OccurredAt >= now() - toIntervalSecond(dateDiff('second', UpdatedAt, now()))",
      ],
      [
        "a multiply over a column",
        "SELECT 1 FROM evaluation_metrics WHERE OccurredAt >= subtractSeconds(now(), multiply(Score, 60))",
      ],
      [
        "an intDiv over a column",
        "SELECT 1 FROM evaluation_metrics WHERE OccurredAt >= subtractSeconds(now(), intDiv(Score, 2))",
      ],
      [
        "a bound that calls a generator",
        "SELECT 1 FROM evaluation_metrics WHERE OccurredAt >= toDateTime(generateUUIDv4())",
      ],
      [
        "the outer side of a LEFT JOIN",
        `SELECT 1 FROM trace_metrics AS t LEFT JOIN evaluation_metrics AS e ON e.TraceId = t.TraceId ` +
          `WHERE e.OccurredAt >= ${START}`,
      ],
      [
        "an unqualified bound with a second table",
        `SELECT 1 FROM evaluation_metrics AS e INNER JOIN trace_metrics AS t ON t.TraceId = e.TraceId ` +
          `WHERE OccurredAt >= ${START}`,
      ],
      [
        "a WITH name spelt like the view",
        `WITH evaluation_metrics AS (SELECT 1 AS OccurredAt) SELECT 1 FROM evaluation_metrics WHERE OccurredAt >= ${START}`,
      ],
      [
        "a database-qualified view whose columns a database-qualified star reads",
        `SELECT lwql.evaluation_metrics.* FROM lwql.evaluation_metrics WHERE OccurredAt >= ${START}`,
      ],
    ])("sends %s as written", (_case, sql) => {
      expect(send(sql)).toBe(sql);
    });
  });
});

describe("given a view whose dedup declares no floor column", () => {
  /** @scenario "A read bounded on another column keeps the whole-history dedup" */
  it("sends a read bounded on its time column as written", () => {
    const sql = `SELECT TraceId FROM judgments WHERE CreatedAt >= ${START}`;

    expect(send(sql)).toBe(sql);
  });
});

describe("given a statement that reads spans, read with FINAL over stored_spans", () => {
  /** @scenario "A spans read bounded below on StartTime merges only the versions from it" */
  it("reads spans__floor from the bound on StartTime, under the name it was written with", () => {
    const where = `WHERE StartTime >= ${START} AND StartTime < ${END}`;
    const model = "SELECT SpanAttributes['gen_ai.request.model'] AS model";

    expect(send(`${model} FROM spans ${where}`)).toBe(
      `${model} FROM spans__floor(lwql_floor = ${floorOf(START)}) AS spans ${where}`,
    );
  });

  /** @scenario "A spans read bounded below on StartTime merges only the versions from it" */
  it("sends a spans read bounded only above, or on EndTime, as written", () => {
    for (const sql of [
      `SELECT count() FROM spans WHERE StartTime < ${END}`,
      `SELECT count() FROM spans WHERE EndTime >= ${START}`,
    ]) {
      expect(send(sql)).toBe(sql);
    }
  });
});

describe("given a statement that reads a latest-in-order view", () => {
  /** @scenario "A read bounded below on a latest-in-order view's floor column reads its floored twin" */
  it("reads trace_metrics' floored twin from the bound on OccurredAt", () => {
    const where = `WHERE OccurredAt >= ${START} AND OccurredAt < ${END}`;

    expect(send(`SELECT TraceId FROM trace_metrics ${where}`)).toBe(
      `SELECT TraceId FROM trace_metrics__floor(lwql_floor = ${floorOf(START)}) ` +
        `AS trace_metrics ${where}`,
    );
  });

  /** @scenario "A read bounded below on a latest-in-order view's floor column reads its floored twin" */
  it("floors a bound that takes the least of two query constants", () => {
    const bound = `least(subtractDays(${START}, 1), subtractDays(${START}, 90))`;

    expect(send(`SELECT 1 FROM trace_metrics WHERE OccurredAt >= ${bound}`)).toContain(
      `trace_metrics__floor(lwql_floor = ${floorOf(bound)})`,
    );
  });

  /** @scenario "A read bounded below on evaluations.ScheduledAt or simulations.StartedAt keeps the whole-history dedup" */
  it.each([
    ["evaluations", "ScheduledAt"],
    ["simulations", "StartedAt"],
  ])("sends a %s read bounded on %s as written", (view, column) => {
    const sql = `SELECT TraceId FROM ${view} WHERE ${column} >= ${START} AND ${column} < ${END}`;

    expect(send(sql)).toBe(sql);
  });

  /** @scenario "A read bounded below on evaluations.ScheduledAt or simulations.StartedAt keeps the whole-history dedup" */
  it("sends a saved widget's aliased evaluations read with a lower date bound as written", () => {
    const sql =
      "SELECT e.EvaluatorName, count() AS runs FROM lwql.evaluations AS e " +
      `WHERE e.ScheduledAt >= least(subtractDays(${START}, 1), subtractDays(${START}, 90)) ` +
      "GROUP BY e.EvaluatorName";

    expect(send(sql)).toBe(sql);
  });

  /** @scenario "Every trace_metrics and traces read of the changes and capability-gap stock queries reads its floored twin" */
  it.each(["ck-trend/changes", "ext-cost-per-doc/changes", "ck-top-ask/gap"])(
    "sends every trace_metrics and traces read of %s to its floored twin",
    (label) => {
      const sql = stock.get(label) ?? "";
      const metricsReads = sql.match(/FROM trace_metrics\b/g) ?? [];
      const tracesReads = sql.match(/FROM traces\b/g) ?? [];
      const sent = send(sql);

      expect(metricsReads.length, label).toBeGreaterThan(0);
      expect(tracesReads.length, label).toBeGreaterThan(0);
      expect(sent.match(/FROM trace_metrics__floor\(lwql_floor = /g), label).toHaveLength(
        metricsReads.length,
      );
      expect(sent.match(/FROM traces__floor\(lwql_floor = /g), label).toHaveLength(
        tracesReads.length,
      );
    },
  );
});

/** The provisioning service's inputs (langwatch-ql-view-provisioning.service.ts). */
const NAMES: LangWatchQLNames = {
  database: "langwatch",
  restrictedUser: "langwatch_lwql",
  settingsProfile: "lwql_restricted",
  keyMapTable: "lwql_api_key_tenant_map",
  tenantSetting: "custom_api_key_hash",
};

describe("given every view the catalog deduplicates", () => {
  const twinStatements = LangWatchQLViewTwinStatementsService.create();
  const catalogShapes = LangWatchQLCatalogShapesService.create();
  const viewDedup = LangWatchQLViewDedupService.create();
  // A PostgreSQL-resident view holds one row per key and renders no dedup.
  const deduplicated = LWQL_VIEW_CATALOG.filter(
    (view) =>
      !catalogShapes.isPostgresResident(view) &&
      viewDedup.strategyFor({ view, dedup: SHIPPED_LWQL_DEDUP }) !== "none",
  );

  /** @scenario "Every deduplicated view floors a bounded read or says why it cannot" */
  it("provisions a floored twin for each view that declares a floor column", () => {
    const floored = deduplicated.filter((view) => view.dedup.floorColumn !== undefined);
    const twinsOf = (view: (typeof floored)[number]) =>
      twinStatements.flooredViewStatements({
        names: NAMES,
        sourceDatabase: "langwatch",
        view,
        dedup: SHIPPED_LWQL_DEDUP,
      });

    expect(floored.map((view) => [view.name, flooredViewNames([view]).length])).toEqual(
      floored.map((view) => [view.name, 1]),
    );
    expect(floored.map((view) => [view.name, twinsOf(view).length])).toEqual(
      floored.map((view) => [view.name, 1]),
    );
  });
});

describe("given a statement that reads coding_session_events Attributes over a window", () => {
  /** @scenario A windowed read reads only the declarations of the window's sessions */
  it("reads coding_session_events__floor from the bound on TimeUnixMs", () => {
    expect(
      send(
        `SELECT Attributes['agent.name'] FROM coding_session_events WHERE TimeUnixMs >= ${START} AND TimeUnixMs < ${END}`,
      ),
    ).toBe(
      `SELECT Attributes['agent.name'] FROM coding_session_events__floor(lwql_floor = ${floorOf(START)}) AS coding_session_events ` +
        `WHERE TimeUnixMs >= ${START} AND TimeUnixMs < ${END}`,
    );
  });
});

describe("given a statement that reads a settled view over trace_evaluation_analytics", () => {
  /** @scenario "A read bounded below on OccurredAt reads the settled view's floored twin" */
  it("reads trace_evaluation_checks__floor from the bound on OccurredAt", () => {
    expect(
      send(
        `SELECT sum(Evaluations) FROM trace_evaluation_checks WHERE OccurredAt >= ${START} AND TraceOccurredAt < ${END}`,
      ),
    ).toBe(
      `SELECT sum(Evaluations) FROM trace_evaluation_checks__floor(lwql_floor = ${floorOf(START)}) AS trace_evaluation_checks ` +
        `WHERE OccurredAt >= ${START} AND TraceOccurredAt < ${END}`,
    );
  });
});

describe("given a pass window scoped onto a statement over conversations", () => {
  /** @scenario "A window on LastTraceAt prunes trace_analytics before the grouping" */
  it("reads conversations__floor from the window's epoch-millisecond start", () => {
    const start = "fromUnixTimestamp64Milli(toInt64(1785542400000))";
    const scoped = `(SELECT * FROM conversations WHERE ((TenantId = 'p1' AND LastTraceAt >= ${start}))) AS conversations`;

    expect(send(`SELECT TraceId FROM ${scoped} WHERE TraceCount >= 2`)).toBe(
      `SELECT TraceId FROM (SELECT * FROM conversations__floor(lwql_floor = ${floorOf(start)}) AS conversations ` +
        `WHERE ((TenantId = 'p1' AND LastTraceAt >= ${start}))) AS conversations WHERE TraceCount >= 2`,
    );
  });
});

describe("given the stock queries that read the trace evaluations", () => {
  const MOVED = [
    "ans-outcomes/totals",
    "ans-topics/topics",
    "att-change/units",
    "att-table/passRates",
    "ck-attention/agreement",
    "ck-attention/reasons",
    "ck-attention/segments",
    "ck-kpis/checks",
    "ck-kpis/outcomes",
    "ck-top-ask/gap",
    "cost-verdict/outcomes",
    "rag-failure-source/trend",
  ];

  /** @scenario "Every read of the trace evaluations in a moved stock query reads the floored twin" */
  it("sends every trace evaluation read of the moved queries to its floored twin", () => {
    for (const label of MOVED) {
      const sql = stock.get(label) ?? "";
      const reads = sql.match(/FROM trace_evaluation_(metrics|checks)\b/g) ?? [];
      const sent = send(sql);

      expect(reads.length, label).toBeGreaterThan(0);
      expect(
        sent.match(/FROM trace_evaluation_(metrics|checks)__floor\(lwql_floor = /g),
        label,
      ).toHaveLength(reads.length);
    }
  });
});

describe("given a statement that reads traces bounded below on OccurredAt", () => {
  /** @scenario "A bounded traces read reads its keyed floored twin" */
  it("reads traces__floor from the bound on OccurredAt with no release flag on", () => {
    const where = `WHERE OccurredAt >= ${START} AND OccurredAt < ${END}`;

    expect(send(`SELECT TraceId FROM traces ${where}`)).toBe(
      `SELECT TraceId FROM traces__floor(lwql_floor = ${floorOf(START)}) AS traces ${where}`,
    );
  });

  /** @scenario "A bounded traces read reads its keyed floored twin" */
  it("floors each reference of a self-join by its own bound", () => {
    const sent = send(
      `SELECT a.TraceId FROM traces AS a INNER JOIN traces AS b ON b.TraceId = a.TraceId ` +
        `WHERE a.OccurredAt >= ${START} AND b.OccurredAt > subtractDays(${START}, 7)`,
    );

    expect(sent).toContain(`traces__floor(lwql_floor = ${floorOf(START)}) AS a`);
    expect(sent).toContain(
      `traces__floor(lwql_floor = ${floorOf(`subtractDays(${START}, 7)`)}) AS b`,
    );
  });
});

describe("given bounded reads of every keyed-floor view", () => {
  const BOUNDED = [
    ["traces", "OccurredAt"],
    ["evaluations", "ScheduledAt"],
    ["simulations", "StartedAt"],
    ["coding_sessions", "StartedAt"],
  ] as const;
  const sendWith = (view: string, column: string, flags: LangWatchQLKeyedFloorFlag[]) => {
    const where = `WHERE ${column} >= ${START} AND ${column} < ${END}`;
    const sql = `SELECT count() FROM ${view} ${where}`;
    const floored =
      `SELECT count() FROM ${view}__floor(lwql_floor = ${floorOf(START)}) ` + `AS ${view} ${where}`;
    const sent = floorLangWatchQLDedup({
      sql,
      database: "lwql",
      views: LWQL_VIEW_CATALOG,
      keyedFloor: new Set(flags),
    });
    if (sent === floored) return "floored";
    if (sent === sql) return "as written";
    return sent;
  };
  const sendAll = (flags: LangWatchQLKeyedFloorFlag[]) =>
    Object.fromEntries(BOUNDED.map(([view, column]) => [view, sendWith(view, column, flags)]));

  /** @scenario "Only the keyed floors of evaluations, simulations and coding_sessions follow a release flag" */
  it("floors all four with the more-views flag on", () => {
    expect(sendAll([LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG])).toEqual({
      traces: "floored",
      evaluations: "floored",
      simulations: "floored",
      coding_sessions: "floored",
    });
  });

  /** @scenario "Only the keyed floors of evaluations, simulations and coding_sessions follow a release flag" */
  it("floors traces alone with the more-views flag off", () => {
    expect(sendAll([])).toEqual({
      traces: "floored",
      evaluations: "as written",
      simulations: "as written",
      coding_sessions: "as written",
    });
  });

  /** @scenario "Only the keyed floors of evaluations, simulations and coding_sessions follow a release flag" */
  it("asks only the flags of the flagged keyed-floor views a statement names", () => {
    const flagsOf = (sql: string) => [...keyedFloorFlagsNamed({ sql, views: LWQL_VIEW_CATALOG })];

    expect(flagsOf("SELECT count() FROM traces")).toEqual([]);
    expect(flagsOf("SELECT count() FROM evaluations")).toEqual([LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG]);
    expect(flagsOf("SELECT count() FROM spans")).toEqual([]);
  });
});

describe("given the keyed floored twins", () => {
  const twinStatements = LangWatchQLViewTwinStatementsService.create();
  const traces = LWQL_VIEW_CATALOG.find((view) => view.name === "traces");
  if (!traces) throw new Error("the catalog has no traces view");
  const twinOf = (view: typeof traces) =>
    twinStatements.flooredViewStatements({
      names: NAMES,
      sourceDatabase: "langwatch",
      view,
      dedup: SHIPPED_LWQL_DEDUP,
    });

  /** @scenario "The keyed floored twin of traces keeps every version of each key with a version from the bound" */
  it("keeps each kept key's newest row by a set led by the sort key, hashed tenant first", () => {
    const [statement = ""] = twinOf(traces);
    const hashed = "sipHash128(`TenantId`, `TraceId`)";

    expect(statement).toContain(
      "  WHERE (`TenantId`, `TraceId`, `UpdatedAt`, `Version`) IN (\n" +
        "    SELECT `TenantId`, `TraceId`, max(`UpdatedAt`), " +
        "argMax(`Version`, (`UpdatedAt`, `Version`))\n" +
        "    FROM langwatch.trace_summaries\n" +
        `    WHERE ${hashed} IN (SELECT ${hashed} FROM langwatch.trace_summaries ` +
        "WHERE `OccurredAt` >= {lwql_floor:DateTime64(3)})\n" +
        "    GROUP BY `TenantId`, `TraceId`\n" +
        "  )\n" +
        "  LIMIT 1 BY `TenantId`, `TraceId`\n",
    );
    expect(statement).not.toContain("`UpdatedAt` DESC");
    expect(statement.match(/sipHash128\((?!`TenantId`)/g) ?? []).toEqual([]);
  });

  /** @scenario "The keyed floored twin of traces keeps every version of each key with a version from the bound" */
  it("refuses to provision a keyed floor whose tenant column is not a dedup key, naming the view", () => {
    const withoutTenantKey = { ...traces, dedup: { ...traces.dedup, keyColumns: ["TraceId"] } };

    expect(() => twinOf(withoutTenantKey)).toThrow(/traces.*tenant/);
  });

  /** @scenario "The keyed floored twin of coding_sessions cuts its in-tuple dedup set to the sessions with a version from the bound" */
  it("restricts coding_sessions' GROUP BY to the sessions with a version from the bound", () => {
    const sessions = LWQL_VIEW_CATALOG.find((view) => view.name === "coding_sessions");
    if (!sessions) throw new Error("the catalog has no coding_sessions view");
    const [statement = ""] = twinOf(sessions);
    const hashed = "sipHash128(`TenantId`, `SessionId`)";

    expect(statement).toContain(
      "    SELECT `TenantId`, `SessionId`, max(`UpdatedAt`)\n" +
        "    FROM langwatch.coding_agent_sessions\n" +
        `    WHERE ${hashed} IN (SELECT ${hashed} FROM langwatch.coding_agent_sessions ` +
        "WHERE `StartedAt` >= {lwql_floor:DateTime64(3)})\n" +
        "    GROUP BY `TenantId`, `SessionId`\n" +
        "  )",
    );
    expect(statement).not.toContain("lwql_grain");
  });

  /** @scenario "The keyed floored twins of evaluations and simulations keep every version of each key with a version from the bound" */
  it.each([
    ["evaluations", "evaluation_runs", "EvaluationId", "ScheduledAt"],
    ["simulations", "simulation_runs", "ScenarioRunId", "StartedAt"],
  ])(
    "keeps %s's keys with a version from the bound, hashed with the tenant first",
    (name, source, key, time) => {
      const view = LWQL_VIEW_CATALOG.find((candidate) => candidate.name === name);
      if (!view) throw new Error(`the catalog has no ${name} view`);
      const [statement = ""] = twinOf(view);
      const hashed = `sipHash128(\`TenantId\`, \`${key}\`)`;

      expect(statement).toContain(
        `  WHERE (\`TenantId\`, \`${key}\`, \`UpdatedAt\`, \`Version\`) IN (\n`,
      );
      expect(statement).toContain(
        `    WHERE ${hashed} IN (SELECT ${hashed} FROM langwatch.${source} ` +
          `WHERE \`${time}\` >= {lwql_floor:DateTime64(3)})\n` +
          `    GROUP BY \`TenantId\`, \`${key}\`\n` +
          `  )\n` +
          `  LIMIT 1 BY \`TenantId\`, \`${key}\`\n`,
      );
      expect(statement).not.toContain("`UpdatedAt` DESC");
    },
  );
});

describe("given a statement that reads coding_sessions bounded below on StartedAt", () => {
  const sessions = LWQL_VIEW_CATALOG.find((view) => view.name === "coding_sessions");
  if (!sessions) throw new Error("the catalog has no coding_sessions view");
  const sql = `SELECT SessionId FROM coding_sessions WHERE StartedAt >= ${START}`;
  const sendWith = (flags: LangWatchQLKeyedFloorFlag[]) =>
    floorLangWatchQLDedup({
      sql,
      database: "lwql",
      views: LWQL_VIEW_CATALOG,
      keyedFloor: new Set(flags),
    });

  /** @scenario "A bounded coding_sessions read follows release_lwql_keyed_floor_more_views" */
  it("asks for the more-views flag, since the view's floor is keyed behind it", () => {
    expect([...keyedFloorFlagsNamed({ sql, views: LWQL_VIEW_CATALOG })]).toEqual([
      LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG,
    ]);
  });

  /** @scenario "A bounded coding_sessions read follows release_lwql_keyed_floor_more_views" */
  it("is not floorable and is sent as written with the more-views flag off", () => {
    expect(isFloorable({ view: sessions, keyedFloor: new Set() })).toBe(false);
    expect(isFloorable({ view: sessions, keyedFloor: false })).toBe(false);
    expect(sendWith([])).toBe(sql);
  });

  /** @scenario "A bounded coding_sessions read follows release_lwql_keyed_floor_more_views" */
  it("is floorable and reads coding_sessions__floor with the more-views flag on", () => {
    const moreViews = new Set([LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG] as const);
    expect(isFloorable({ view: sessions, keyedFloor: moreViews })).toBe(true);
    expect(sendWith([LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG])).toBe(
      `SELECT SessionId FROM coding_sessions__floor(lwql_floor = ${floorOf(START)}) ` +
        `AS coding_sessions WHERE StartedAt >= ${START}`,
    );
  });
});

describe("given the derived views' floors", () => {
  const twinStatements = LangWatchQLViewTwinStatementsService.create();
  const twinOf = (name: string) => {
    const view = LWQL_VIEW_CATALOG.find((candidate) => candidate.name === name);
    if (!view) throw new Error(`the catalog has no ${name} view`);
    const [statement = ""] = twinStatements.flooredViewStatements({
      names: NAMES,
      sourceDatabase: "langwatch",
      view,
      dedup: SHIPPED_LWQL_DEDUP,
    });
    return { view, statement };
  };

  /** @scenario "A bounded read of a derived view whose writer keeps its time column reads its stable twin" */
  it("reads logs__floor from the bound on TimeUnixMs", () => {
    const where = `WHERE TimeUnixMs >= ${START} AND TimeUnixMs < ${END}`;

    expect(send(`SELECT count() FROM logs ${where}`)).toBe(
      `SELECT count() FROM logs__floor(lwql_floor = ${floorOf(START)}) AS logs ${where}`,
    );
  });

  /** @scenario "A bounded read of a derived view whose writer keeps its time column reads its stable twin" */
  it("keeps only logs' versions from the bound before taking the latest of each", () => {
    const { view, statement } = twinOf("logs");

    expect(view.dedup.floorKind).toBe("stable");
    expect(statement).toMatch(/^CREATE OR REPLACE VIEW langwatch\.logs__floor\n/);
    expect(statement).toContain("    WHERE `TimeUnixMs` >= {lwql_floor:DateTime64(3)}\n");
    expect(statement).toContain("lwql_grain");
  });

  /** @scenario "A derived view whose writer can move its time column earlier takes a keyed twin" */
  it("cuts billing_events' in-tuple set to the keys with a version from the bound", () => {
    const { view, statement } = twinOf("billing_events");
    const hashed = "sipHash128(`TenantId`, `OrganizationId`, `DeduplicationKeyHash`)";

    expect(statement).toContain(
      "    SELECT `OrganizationId`, `DeduplicationKeyHash`, max(`UpdatedAt`)\n" +
        "    FROM langwatch.billable_events\n" +
        `    WHERE ${hashed} IN (SELECT ${hashed} FROM langwatch.billable_events ` +
        "WHERE `EventTimestamp` >= {lwql_floor:DateTime64(3)})\n" +
        "    GROUP BY `OrganizationId`, `DeduplicationKeyHash`\n",
    );
    expect(view.dedup.historyExemption).toMatchObject({ kind: "debt", waives: "rowsRead" });
  });

  /** @scenario "A twin over a coarser time column truncates the floor down to that column's type" */
  it.each([
    ["governance_daily_cost_rollup", "Day", "toDate"],
    ["governance_hourly_kpis", "HourBucket", "toDateTime"],
  ])("casts %s's DateTime64 floor to %s's type with %s", (name, column, cast) => {
    const { statement } = twinOf(name);

    expect(statement).toContain(`\`${column}\` >= ${cast}({lwql_floor:DateTime64(3)})`);
    expect(new Set(statement.match(/\{lwql_floor:[^}]*\}/g))).toEqual(
      new Set(["{lwql_floor:DateTime64(3)}"]),
    );
  });

  /** @scenario "A rollup read bounded below on its partition month reads only the partitions from that month" */
  it("sends a month's first day to the rollup's twin, which reads from that month", () => {
    const month = "toYear(subtractDays(now(), 30)) * 100 + toMonth(subtractDays(now(), 30))";
    const instant = `makeDate(intDiv((${month}), 100), (${month}) % 100, 1)`;
    const where = `WHERE PartitionMonth >= ${month}`;
    const { view, statement } = twinOf("simulation_metric_rollups");

    const floor = `toTimeZone(toDateTime64(${instant}, 3), timezone())`;
    expect(send(`SELECT TraceId FROM simulation_metric_rollups ${where}`)).toBe(
      `SELECT TraceId FROM simulation_metric_rollups__floor(lwql_floor = ${floor}) ` +
        `AS simulation_metric_rollups ${where}`,
    );
    expect(statement).toContain(
      "\nPREWHERE src.`PartitionMonth` >= toYYYYMM({lwql_floor:DateTime64(3)})\n",
    );
    // The view's own GROUP BY closes the statement; a column's expression may hold another.
    expect(statement.indexOf("\nPREWHERE src.")).toBeLessThan(statement.lastIndexOf("\nGROUP BY "));
    expect(view.dedup.historyExemption).toBeUndefined();
  });
});

describe("given coding_tool_results' floored twin", () => {
  const view = LWQL_VIEW_CATALOG.find(({ name }) => name === "coding_tool_results");
  if (!view) throw new Error("the catalog has no coding_tool_results view");

  /** @scenario "The floored twin of coding_tool_results joins every request body of the traces with a tool call from its bound" */
  it("reads coding_tool_results__floor from the bound on StartTime", () => {
    const where = `WHERE StartTime >= ${START}`;

    expect(send(`SELECT OutputText FROM coding_tool_results ${where}`)).toBe(
      `SELECT OutputText FROM coding_tool_results__floor(lwql_floor = ${floorOf(START)}) ` +
        `AS coding_tool_results ${where}`,
    );
  });

  /** @scenario "The floored twin of coding_tool_results joins every request body of the traces with a tool call from its bound" */
  it("joins every request body of the traces with a tool call from the bound", () => {
    const [statement = ""] = LangWatchQLViewTwinStatementsService.create().flooredViewStatements({
      names: NAMES,
      sourceDatabase: "langwatch",
      view,
      dedup: SHIPPED_LWQL_DEDUP,
    });

    expect(statement).not.toContain("INTERVAL 7 DAY");
    expect(statement).toContain(
      "LEFT JOIN (\n" +
        "  SELECT TenantId, CorrelationTraceId, EventName, ProviderSessionId, AttributesJson, " +
        "TimeUnixMs\n" +
        "  FROM langwatch.log_records\n" +
        "  WHERE EventName = 'api_request_body'\n" +
        "    AND (TenantId, CorrelationTraceId) IN (\n" +
        "      SELECT TenantId, TraceId FROM langwatch.stored_spans\n" +
        "      WHERE StartTime >= {lwql_floor:DateTime64(3)} AND SpanName = 'claude_code.tool'\n" +
        "    )\n" +
        ") AS l ON ",
    );
  });
});
