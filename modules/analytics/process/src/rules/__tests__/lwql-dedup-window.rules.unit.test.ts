/**
 * @vitest-environment node
 * A statement's read of traces between two dates is sent to the view's windowed twin, whose dedup
 * reads only the traces with a version between them; every other read is sent as written.
 * @see specs/lwql/dedup-window.feature
 */
import { describe, expect, it } from "vitest";

import {
  LangWatchQLViewStatementsService,
  SHIPPED_LWQL_DEDUP,
} from "../../features/provisioning/services/langwatch-ql-view-statements.service.ts";
import { LangWatchQLViewTwinStatementsService } from "../../features/provisioning/services/langwatch-ql-view-twin-statements.service.ts";
import { LangWatchQLAccessModelDefinitionService } from "../../services/langwatch-ql-access-model-definition.service.ts";
import type { LangWatchQLNames } from "../../services/langwatch-ql-access-model.service.ts";
import { restrictLangWatchQLToWindow, windowedViewNames } from "../lwql-dedup-window.rules.ts";
import { LWQL_VIEW_CATALOG, pickLwqlViewByName } from "../lwql-view-catalog.rules.ts";

const NAMES: LangWatchQLNames = {
  database: "lwql",
  restrictedUser: "lwql_reader",
  settingsProfile: "lwql_profile",
  keyMapTable: "lwql_key_map",
  tenantSetting: "custom_lwql_key",
};

const cut = (sql: string) =>
  restrictLangWatchQLToWindow({ sql, database: "lwql", views: LWQL_VIEW_CATALOG });
const send = (sql: string) => cut(sql).sql;

const instant = (bound: string) => `toTimeZone(toDateTime64((${bound}), 3), 'UTC')`;
const twin = ({ from, to }: { from: string; to: string }) =>
  `traces__window(lwql_window_from = ${from}, lwql_window_to = ${to})`;

const A = "'2026-08-01'";
const B = "'2026-08-02'";
const DAY = `OccurredAt >= ${A} AND OccurredAt < ${B}`;
const DAY_TWIN = twin({ from: instant(A), to: instant(B) });
const PERIOD = "OccurredAt >= {period_start:DateTime} AND OccurredAt < {period_end:DateTime}";
const PERIOD_TWIN = twin({
  from: instant("{period_start:DateTime}"),
  to: instant("{period_end:DateTime}"),
});

function statementOf(name: string) {
  const view = pickLwqlViewByName(name);
  if (!view) throw new Error(`${name} is not in the catalog`);
  return { names: NAMES, sourceDatabase: "app", view, dedup: SHIPPED_LWQL_DEDUP };
}

describe("given the shipped catalogue", () => {
  const twinStatements = LangWatchQLViewTwinStatementsService.create();

  describe("when its windowed twins are listed", () => {
    /** @scenario "The traces view gets a windowed twin" */
    it("names the traces twin alone", () => {
      expect(windowedViewNames(LWQL_VIEW_CATALOG)).toEqual(["traces__window"]);
    });
  });

  describe("when the traces twin is rendered", () => {
    /** @scenario "The traces view gets a windowed twin" */
    it("is the view with the dates read before LIMIT 1 BY, and nothing else", () => {
      const statement = statementOf("traces");
      const written = LangWatchQLViewStatementsService.create().viewStatement(statement);
      const twins = twinStatements.windowedViewStatements(statement);
      const condition =
        "  WHERE (`TenantId`, `TraceId`) IN (SELECT `TenantId`, `TraceId` FROM app.trace_summaries " +
        "WHERE `OccurredAt` >= {lwql_window_from:DateTime64(3, 'UTC')} " +
        "AND `OccurredAt` <= {lwql_window_to:DateTime64(3, 'UTC')})\n";

      expect(twins).toHaveLength(1);
      const [rendered = ""] = twins;
      expect(rendered).toMatch(/^CREATE OR REPLACE VIEW lwql\.traces__window\n/);
      expect(rendered).toContain(`  FROM app.trace_summaries\n${condition}  ORDER BY `);
      expect(rendered.replace("traces__window", "traces").replace(condition, "")).toBe(written);
    });

    /** @scenario "The traces view gets a windowed twin" */
    it("gives no twin to a view a caller's dates already reach", () => {
      expect(twinStatements.windowedViewStatements(statementOf("spans"))).toEqual([]);
    });
  });

  describe("when the access model is built", () => {
    /** @scenario "The traces view gets a windowed twin" */
    it("grants SELECT on the twin, beside its view", () => {
      const service = LangWatchQLAccessModelDefinitionService.create();
      const definition = service.build({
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

      const ddl = service.renderDdl(definition);

      const grant = ddl.find((statement) => statement.startsWith("GRANT ")) ?? "";
      expect(grant).toMatch(/(GRANT |\n {2})SELECT ON lwql\.traces__window(,|\n)/);
    });
  });
});

describe("given a statement that bounds traces on both sides", () => {
  const REWRITTEN: readonly (readonly [string, string, string])[] = [
    [
      "a bare view, which keeps its name as the alias",
      `SELECT TraceId FROM traces WHERE ${DAY}`,
      `SELECT TraceId FROM ${DAY_TWIN} AS traces WHERE ${DAY}`,
    ],
    [
      "a database-qualified view",
      `SELECT TraceId FROM lwql.traces WHERE ${DAY} AND SpanCount > 1`,
      `SELECT TraceId FROM lwql.${DAY_TWIN} AS traces WHERE ${DAY} AND SpanCount > 1`,
    ],
    [
      "an aliased view",
      `SELECT t.TraceId FROM traces AS t WHERE t.OccurredAt >= ${A} AND t.OccurredAt < ${B}`,
      `SELECT t.TraceId FROM ${DAY_TWIN} AS t WHERE t.OccurredAt >= ${A} AND t.OccurredAt < ${B}`,
    ],
    [
      "the period parameters",
      `SELECT TraceId FROM traces WHERE ${PERIOD}`,
      `SELECT TraceId FROM ${PERIOD_TWIN} AS traces WHERE ${PERIOD}`,
    ],
    [
      "the left of an ASOF join",
      `SELECT t.TraceId FROM traces AS t ASOF JOIN spans AS s ON t.TenantId = s.TenantId AND t.OccurredAt >= s.StartTime WHERE t.OccurredAt >= ${A} AND t.OccurredAt < ${B}`,
      `SELECT t.TraceId FROM ${DAY_TWIN} AS t ASOF JOIN spans AS s ON t.TenantId = s.TenantId AND t.OccurredAt >= s.StartTime WHERE t.OccurredAt >= ${A} AND t.OccurredAt < ${B}`,
    ],
    [
      "a grouped read",
      `SELECT TraceName, count() AS n FROM traces WHERE ${DAY} GROUP BY TraceName`,
      `SELECT TraceName, count() AS n FROM ${DAY_TWIN} AS traces WHERE ${DAY} GROUP BY TraceName`,
    ],
    [
      "a trace subquery alone, when the read around it has no dates",
      `SELECT TraceId FROM traces WHERE TraceId IN (SELECT TraceId FROM traces WHERE ${DAY})`,
      `SELECT TraceId FROM traces WHERE TraceId IN (SELECT TraceId FROM ${DAY_TWIN} AS traces WHERE ${DAY})`,
    ],
  ];

  describe("when a pass sends it", () => {
    /** @scenario "A read of traces bounded on both sides goes to the windowed twin" */
    it.each(REWRITTEN)("reads the twin between the dates for %s", (_shape, sql, expected) => {
      expect(cut(sql)).toEqual({ sql: expected, twins: ["lwql.traces__window"] });
    });

    /** @scenario "A read of traces bounded on both sides goes to the windowed twin" */
    it("takes the latest of several starts and the earliest of several ends", () => {
      const sql = `SELECT TraceId FROM traces WHERE ${DAY} AND OccurredAt > '2026-07-01' AND OccurredAt <= '2026-09-01'`;
      expect(send(sql)).toContain(
        twin({
          from: `greatest(${instant(A)}, ${instant("'2026-07-01'")})`,
          to: `least(${instant(B)}, ${instant("'2026-09-01'")})`,
        }),
      );
    });
  });
});

describe("given a statement that does not bound traces on both sides", () => {
  const AS_WRITTEN: readonly (readonly [string, string])[] = [
    ["no bound", "SELECT TraceId FROM traces"],
    ["a start alone", `SELECT TraceId FROM traces WHERE OccurredAt >= ${A}`],
    ["an end alone", `SELECT TraceId FROM traces WHERE OccurredAt < ${B}`],
    ["dates under OR", `SELECT TraceId FROM traces WHERE (${DAY}) OR SpanCount > 1`],
    ["dates under NOT", `SELECT TraceId FROM traces WHERE NOT (${DAY})`],
    [
      "dates on another column",
      `SELECT TraceId FROM traces WHERE CreatedAt >= ${A} AND CreatedAt < ${B}`,
    ],
    [
      "an end that differs by row",
      `SELECT TraceId FROM traces WHERE OccurredAt >= ${A} AND OccurredAt < UpdatedAt`,
    ],
    [
      "an end that may be NULL",
      `SELECT TraceId FROM traces WHERE OccurredAt >= ${A} AND OccurredAt < {hi:Nullable(DateTime)}`,
    ],
    [
      "a WITH of the view's name",
      `WITH traces AS (SELECT * FROM lwql.trace_metrics) SELECT TraceId FROM traces WHERE ${DAY}`,
    ],
    [
      "traces on the right of an ASOF join",
      `SELECT s.TraceId FROM spans AS s ASOF JOIN traces AS t ON s.TenantId = t.TenantId AND s.StartTime >= t.OccurredAt WHERE t.OccurredAt >= ${A} AND t.OccurredAt < ${B}`,
    ],
    ["a view with no windowed twin", `SELECT TraceId FROM trace_metrics WHERE ${DAY}`],
    ["a statement that does not parse", `SELECT TraceId FROM traces WHERE (${DAY}`],
  ];

  describe("when a pass sends it", () => {
    /** @scenario "A read of traces that is not bounded on both sides is sent as written" */
    it.each(AS_WRITTEN)("sends %s as written", (_shape, sql) => {
      expect(cut(sql)).toEqual({ sql, twins: [] });
    });
  });
});
