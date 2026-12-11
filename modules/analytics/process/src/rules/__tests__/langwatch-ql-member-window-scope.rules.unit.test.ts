/**
 * An aggregate's statement is kept to its members inside their grants' windows: the row policy
 * bounds the tenants, this rewrite bounds when each member is read from.
 * @see specs/lwql/aggregate-reads.feature
 */
import {
  type LangWatchQLMemberWindow,
  LangWatchQLShadowedViewError,
  LangWatchQLTableModifierError,
} from "@langwatch/analytics-contract";
import { describe, expect, it } from "vitest";

import {
  LangWatchQLCatalogShapesService,
  type LangWatchQLViewDefinition,
} from "../../services/langwatch-ql-catalog-shapes.service.ts";
import {
  hydratableProjects,
  scopeLangWatchQL,
  windowsNaming,
} from "../langwatch-ql-query-scope.rules.ts";
import { LWQL_VIEW_CATALOG } from "../lwql-view-catalog.rules.ts";

const SHARED_FROM = Date.parse("2026-03-01T00:00:00.000Z");
const WHOLE_A: LangWatchQLMemberWindow = { projectId: "project_a", from: 0 };
const DATED_B: LangWatchQLMemberWindow = { projectId: "project_b", from: SHARED_FROM };

const traces = LWQL_VIEW_CATALOG.find((view) => view.name === "traces");
if (!traces) throw new Error("the catalogue has no traces view");
const { timeColumn: _dropped, ...tracesWithoutTime } = traces;
const UNDATED: LangWatchQLViewDefinition = { ...tracesWithoutTime, name: "undated" };
const UNTENANTED: LangWatchQLViewDefinition = {
  ...traces,
  name: "untenanted",
  columns: traces.columns.filter((column) => column.name !== "TenantId"),
};
const VIEWS = [...LWQL_VIEW_CATALOG, UNDATED, UNTENANTED];
// A view with neither column is one the windows cannot reach through a trace.
const POSTGRES_VIEW = LangWatchQLCatalogShapesService.create()
  .postgresViews(LWQL_VIEW_CATALOG)
  .find((view) => !view.columns.some(({ name }) => name === "Origin" || name === "TraceId"));
if (!POSTGRES_VIEW) throw new Error("the catalogue has no un-narrowed PostgreSQL-resident view");

const B_FROM = `(TenantId = 'project_b' AND OccurredAt >= fromUnixTimestamp64Milli(toInt64(${SHARED_FROM})))`;
const MEMBERS = `(TenantId IN ('project_a') OR ${B_FROM})`;

/**
 * Scopes `sql`; the caller reads exactly the windows' projects, else project A alone, unless
 * `projectIds` says otherwise.
 */
function scope({
  sql,
  memberWindows,
  timeWindow,
  projectIds = memberWindows?.map((window) => window.projectId) ?? ["project_a"],
}: {
  sql: string;
  memberWindows?: readonly LangWatchQLMemberWindow[];
  timeWindow?: { start: string; end: string };
  projectIds?: readonly string[];
}): string {
  return scopeLangWatchQL({
    sql,
    database: "analytics",
    views: VIEWS,
    ...(memberWindows ? { memberWindows } : {}),
    ...(timeWindow ? { timeWindow } : {}),
    projectIds,
  });
}

/** What a read over several projects appends to a view keyed by `keys`, in order. */
const keptOnce = (keys: readonly string[]) => {
  const quoted = keys.map((key) => `\`${key}\``).join(", ");
  return ` ORDER BY ${quoted}, \`TenantId\` LIMIT 1 BY ${quoted}`;
};

function captureRefusal(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("expected the rewrite to refuse");
}

describe("scopeLangWatchQL with member windows", () => {
  describe("given a member shared from a point in time", () => {
    /** @scenario "Every view the statement reads is narrowed to each member's window" */
    it("keeps whole-history members outright and the dated member from its start", () => {
      expect(scope({ sql: "SELECT count() FROM traces", memberWindows: [WHOLE_A, DATED_B] })).toBe(
        `SELECT count() FROM (SELECT * FROM traces WHERE ${MEMBERS}) AS traces`,
      );
    });

    /** @scenario "A view joined to itself is narrowed on both sides" */
    it("narrows every reference to the same view", () => {
      const scoped = scope({
        sql: "SELECT count() FROM traces AS a JOIN traces AS b ON a.TraceId = b.TraceId",
        memberWindows: [WHOLE_A, DATED_B],
      });

      expect(scoped).toBe(
        `SELECT count() FROM (SELECT * FROM traces WHERE ${MEMBERS}) AS a ` +
          `JOIN (SELECT * FROM traces WHERE ${MEMBERS}) AS b ON a.TraceId = b.TraceId`,
      );
    });

    it("narrows a view read inside a WITH body", () => {
      const scoped = scope({
        sql: "WITH t AS (SELECT TraceId FROM traces) SELECT count() FROM t",
        memberWindows: [WHOLE_A, DATED_B],
      });

      expect(scoped).toBe(
        `WITH t AS (SELECT TraceId FROM (SELECT * FROM traces WHERE ${MEMBERS}) AS traces) ` +
          "SELECT count() FROM t",
      );
    });

    /** @scenario "A view with no time column reads only members shared for their whole history" */
    it("keeps only whole-history members on a view with no time column", () => {
      expect(scope({ sql: "SELECT count() FROM undated", memberWindows: [WHOLE_A, DATED_B] })).toBe(
        "SELECT count() FROM (SELECT * FROM undated WHERE (TenantId IN ('project_a'))) AS undated",
      );
    });

    /** @scenario "A member window on the kept copy does not hide a row a sibling's window admits" */
    it("keeps one copy of a fanned-out view's row only after the windows pick the copies", () => {
      const budgets = VIEWS.find((view) => view.name === "gateway_budgets");
      if (!budgets?.timeColumn) throw new Error("gateway_budgets has no time column");
      const picks =
        `(TenantId IN ('project_a') OR (TenantId = 'project_b' AND ` +
        `${budgets.timeColumn} >= fromUnixTimestamp64Milli(toInt64(${SHARED_FROM}))))`;

      expect(
        scope({ sql: "SELECT count() FROM gateway_budgets", memberWindows: [WHOLE_A, DATED_B] }),
      ).toBe(
        `SELECT count() FROM (SELECT * FROM gateway_budgets WHERE ${picks}` +
          `${keptOnce(["GatewayBudgetId"])}) AS gateway_budgets`,
      );
    });

    it("reads nothing from a view with no time column when every member is dated", () => {
      expect(scope({ sql: "SELECT count() FROM undated", memberWindows: [DATED_B] })).toBe(
        "SELECT count() FROM (SELECT * FROM undated WHERE 0) AS undated",
      );
    });

    it("reads nothing from a view that names no tenant", () => {
      expect(
        scope({ sql: "SELECT count() FROM untenanted", memberWindows: [WHOLE_A, DATED_B] }),
      ).toBe("SELECT count() FROM (SELECT * FROM untenanted WHERE 0) AS untenanted");
    });

    it("reads nothing from a view outside the catalogue", () => {
      expect(
        scope({ sql: "SELECT count() FROM analytics.unknown", memberWindows: [DATED_B] }),
      ).toBe("SELECT count() FROM (SELECT * FROM analytics.unknown WHERE 0) AS unknown");
    });

    it("adds the window alone, with no origin filter beside it", () => {
      const scoped = scope({
        sql: "SELECT count() FROM trace_metrics",
        memberWindows: [WHOLE_A, DATED_B],
      });

      expect(scoped).toBe(
        "SELECT count() FROM (SELECT * FROM trace_metrics WHERE " +
          `(TenantId IN ('project_a') OR (TenantId = 'project_b' AND ` +
          `OccurredAt >= fromUnixTimestamp64Milli(toInt64(${SHARED_FROM}))))) AS trace_metrics`,
      );
    });

    it("escapes a member id as a literal", () => {
      const scoped = scope({
        sql: "SELECT count() FROM traces",
        memberWindows: [{ projectId: "o'x", from: SHARED_FROM }],
      });

      expect(scoped).toContain("TenantId = 'o\\'x'");
    });

    /** @scenario "FINAL or SAMPLE on a narrowed view is refused with a clear message" */
    it.each([
      ["FINAL", "SELECT count() FROM traces FINAL"],
      ["SAMPLE", "SELECT count() FROM traces AS t SAMPLE 0.5"],
    ])("refuses %s instead of sending a statement the store rejects", (modifier, sql) => {
      const refusal = captureRefusal(() => scope({ sql, memberWindows: [WHOLE_A, DATED_B] }));

      expect(refusal).toBeInstanceOf(LangWatchQLTableModifierError);
      expect((refusal as LangWatchQLTableModifierError).meta).toEqual({ modifiers: [modifier] });
    });

    /** @scenario "FINAL or SAMPLE on a subquery is refused with a clear message" */
    it("refuses SAMPLE on a subquery over a narrowed view", () => {
      const refusal = captureRefusal(() =>
        scope({
          sql: "SELECT count() FROM (SELECT * FROM traces) AS q SAMPLE 0.5",
          memberWindows: [WHOLE_A, DATED_B],
        }),
      );

      expect((refusal as LangWatchQLTableModifierError).meta).toEqual({ modifiers: ["SAMPLE"] });
    });

    /** @scenario "A WITH name spelt like a narrowed view is refused" */
    it.each([
      [
        "declared in a subquery the outer view sits beside",
        "SELECT count() FROM traces WHERE 1 IN (WITH traces AS (SELECT 1 AS n) SELECT n FROM traces)",
      ],
      [
        "declared in one branch of a UNION",
        "SELECT count() FROM traces UNION ALL (WITH traces AS (SELECT 1 AS n) SELECT n FROM traces)",
      ],
      ["spelt in another case", "WITH Traces AS (SELECT 1 AS n) SELECT count() FROM traces"],
    ])("refuses a WITH name %s, which would hide the view from the window", (_case, sql) => {
      const refusal = captureRefusal(() => scope({ sql, memberWindows: [WHOLE_A, DATED_B] }));

      expect(refusal).toBeInstanceOf(LangWatchQLShadowedViewError);
      expect((refusal as LangWatchQLShadowedViewError).meta).toEqual({ names: ["traces"] });
    });

    it("narrows the outer view beside a nested WITH whose name is no view's", () => {
      const scoped = scope({
        sql: "SELECT count() FROM traces WHERE 1 IN (WITH t AS (SELECT 1 AS n) SELECT n FROM t)",
        memberWindows: [WHOLE_A, DATED_B],
      });

      expect(scoped).toBe(
        `SELECT count() FROM (SELECT * FROM traces WHERE ${MEMBERS}) AS traces ` +
          "WHERE 1 IN (WITH t AS (SELECT 1 AS n) SELECT n FROM t)",
      );
    });
  });

  describe("given a dated member's evaluations", () => {
    const traceInside = (bound = "") =>
      "(ifNull(TraceId, '') = '' OR (TenantId, TraceId) IN (SELECT TenantId, TraceId " +
      "FROM analytics.traces WHERE TenantId = 'project_b' " +
      `AND OccurredAt >= fromUnixTimestamp64Milli(toInt64(${SHARED_FROM}))${bound}))`;

    /** @scenario "The aggregate counts a member's evaluations by when their trace occurred" */
    it("reads an evaluation only when its trace is inside the window", () => {
      expect(
        scope({ sql: "SELECT count() FROM evaluations", memberWindows: [WHOLE_A, DATED_B] }),
      ).toBe(
        "SELECT count() FROM (SELECT * FROM evaluations WHERE (TenantId IN ('project_a') OR " +
          "(TenantId = 'project_b' AND " +
          `ScheduledAt >= fromUnixTimestamp64Milli(toInt64(${SHARED_FROM})) AND ${traceInside()}))) ` +
          "AS evaluations",
      );
    });

    /** @scenario "An aggregate reads a dated member's trace evaluations only for traces inside its window" */
    it.each(["trace_evaluation_metrics", "trace_evaluation_checks"])(
      "reads %s only when its trace is inside the window",
      (view) => {
        expect(scope({ sql: `SELECT count() FROM ${view}`, memberWindows: [DATED_B] })).toBe(
          `SELECT count() FROM (SELECT * FROM ${view} WHERE ((TenantId = 'project_b' AND ` +
            `OccurredAt >= fromUnixTimestamp64Milli(toInt64(${SHARED_FROM})) AND ${traceInside()}))) ` +
            `AS ${view}`,
        );
      },
    );

    it("bounds the trace lookup by the statement's period, as the origin lookup is bounded", () => {
      const windowStart = "toDateTime('2026-03-10 00:00:00', 'UTC')";
      const windowEnd = "toDateTime('2026-03-13 00:00:00', 'UTC')";
      const lookupBound =
        ` AND OccurredAt >= subtractDays(subtractSeconds(${windowStart}, ` +
        `dateDiff('second', ${windowStart}, ${windowEnd})), 1)`;

      expect(
        scope({
          sql: "SELECT count() FROM evaluations",
          memberWindows: [DATED_B],
          timeWindow: { start: "2026-03-10T00:00:00.000Z", end: "2026-03-13T00:00:00.000Z" },
        }),
      ).toBe(
        "SELECT count() FROM (SELECT * FROM evaluations WHERE ((TenantId = 'project_b' AND " +
          `ScheduledAt >= fromUnixTimestamp64Milli(toInt64(${SHARED_FROM})) AND ` +
          `${traceInside(lookupBound)}))) AS evaluations`,
      );
    });

    it("reads no dated member from the per-minute evaluation rollup, which names no trace", () => {
      expect(
        scope({
          sql: "SELECT sum(EvalCount) FROM evaluation_metrics_by_minute",
          memberWindows: [WHOLE_A, DATED_B],
        }),
      ).toBe(
        "SELECT sum(EvalCount) FROM (SELECT * FROM evaluation_metrics_by_minute " +
          "WHERE (TenantId IN ('project_a'))) AS evaluation_metrics_by_minute",
      );
    });

    it("reads no dated member's evaluations when the traces view is out of reach", () => {
      const scoped = scopeLangWatchQL({
        sql: "SELECT count() FROM evaluations",
        database: "analytics",
        views: VIEWS.filter((view) => view.name !== "traces"),
        memberWindows: [WHOLE_A, DATED_B],
        projectIds: ["project_a", "project_b"],
      });

      expect(scoped).toBe(
        "SELECT count() FROM (SELECT * FROM evaluations WHERE (TenantId IN ('project_a'))) " +
          "AS evaluations",
      );
    });

    it("keeps a trace view's window on the trace's own time", () => {
      expect(scope({ sql: "SELECT count() FROM traces", memberWindows: [DATED_B] })).toBe(
        `SELECT count() FROM (SELECT * FROM traces WHERE (${B_FROM})) AS traces`,
      );
    });
  });

  describe("given members all shared for their whole history", () => {
    it("runs the statement as written, since the row policy bounds them exactly", () => {
      const sql = "SELECT count() FROM traces";

      expect(scope({ sql, memberWindows: [WHOLE_A] })).toBe(sql);
    });

    it("leaves FINAL in place, since the statement is not rewritten", () => {
      const sql = "SELECT count() FROM traces FINAL";

      expect(scope({ sql, memberWindows: [WHOLE_A] })).toBe(sql);
    });

    /** @scenario "FINAL or SAMPLE on a subquery is refused with a clear message" */
    it("refuses FINAL on a subquery, though the statement is not rewritten", () => {
      const refusal = captureRefusal(() =>
        scope({
          sql: "SELECT count() FROM (SELECT * FROM traces) FINAL",
          memberWindows: [WHOLE_A],
        }),
      );

      expect(refusal).toBeInstanceOf(LangWatchQLTableModifierError);
    });

    it("refuses FINAL on a PostgreSQL-resident view, which the store rejects", () => {
      const refusal = captureRefusal(() =>
        scope({ sql: `SELECT count() FROM ${POSTGRES_VIEW.name} FINAL`, memberWindows: [WHOLE_A] }),
      );

      expect(refusal).toBeInstanceOf(LangWatchQLTableModifierError);
    });
  });

  describe("given a plain project", () => {
    /** @scenario "A plain project's statement is left as written" */
    it("runs the statement as written", () => {
      const sql = "SELECT count() FROM traces JOIN spans USING TraceId";

      expect(scope({ sql })).toBe(sql);
    });

    /** @scenario "FINAL or SAMPLE on a PostgreSQL-resident view is refused with a clear message" */
    it.each([
      ["FINAL", `SELECT count() FROM ${POSTGRES_VIEW.name} FINAL`],
      ["SAMPLE", `SELECT count() FROM ${POSTGRES_VIEW.name} AS p SAMPLE 0.5`],
    ])("refuses %s on a PostgreSQL-resident view instead of sending it", (modifier, sql) => {
      const refusal = captureRefusal(() => scope({ sql }));

      expect(refusal).toBeInstanceOf(LangWatchQLTableModifierError);
      expect((refusal as LangWatchQLTableModifierError).meta).toEqual({ modifiers: [modifier] });
    });

    /** @scenario "FINAL or SAMPLE on a subquery is refused with a clear message" */
    it.each([
      [
        "FINAL",
        "over a Postgres view",
        `SELECT count() FROM (SELECT * FROM ${POSTGRES_VIEW.name}) FINAL`,
      ],
      [
        "SAMPLE",
        "over a ClickHouse view",
        "SELECT count() FROM (SELECT * FROM traces) AS q SAMPLE 0.5",
      ],
      [
        "FINAL",
        "nested in another",
        "SELECT count() FROM (SELECT * FROM (SELECT * FROM traces) FINAL)",
      ],
    ])("refuses %s on a subquery %s instead of sending it", (modifier, _case, sql) => {
      const refusal = captureRefusal(() => scope({ sql }));

      expect(refusal).toBeInstanceOf(LangWatchQLTableModifierError);
      expect((refusal as LangWatchQLTableModifierError).meta).toEqual({ modifiers: [modifier] });
    });

    /** @scenario "FINAL or SAMPLE on a subquery is refused with a clear message" */
    it("leaves FINAL on a ClickHouse view in place, since the store accepts it", () => {
      const sql = "SELECT count() FROM traces FINAL";

      expect(scope({ sql })).toBe(sql);
    });

    it("leaves FINAL on a WITH name spelt like a PostgreSQL-resident view in place", () => {
      const sql = `WITH ${POSTGRES_VIEW.name} AS (SELECT 1 AS n) SELECT n FROM ${POSTGRES_VIEW.name} FINAL`;

      expect(scope({ sql })).toBe(sql);
    });

    it("returns a statement that does not parse unchanged, for the validator to refuse", () => {
      const sql = "SELECT count( FROM traces FINAL";

      expect(scope({ sql })).toBe(sql);
    });
  });
});

describe("hydratableProjects", () => {
  const A = { id: "project_a", lwqlKey: "key_a" };
  const B = { id: "project_b", lwqlKey: "key_b" };

  /** @scenario "App functions read text only from members shared for their whole history" */
  it("reads text from whole-history members only on an aggregate", () => {
    expect(hydratableProjects({ projects: [A, B], memberWindows: [WHOLE_A, DATED_B] })).toEqual([
      A,
    ]);
  });

  it("reads text from every project of a plain run", () => {
    expect(hydratableProjects({ projects: [A, B], memberWindows: undefined })).toEqual([A, B]);
  });
});

describe("windowsNaming", () => {
  const READERS = ["project_a", "project_b"];

  /** @scenario "A read where every project has its own whole-history window is left as written" */
  it("leaves the statement as written when each project has its own whole-history window", () => {
    const sql = "SELECT count() FROM traces";

    expect(
      scope({
        sql,
        memberWindows: [WHOLE_A, { projectId: "project_b", from: 0 }],
        projectIds: READERS,
      }),
    ).toBe(sql);
  });

  /** @scenario "A member window for a project the caller cannot read is dropped" */
  it("drops a window naming a project outside the caller's projects", () => {
    const outsider: LangWatchQLMemberWindow = { projectId: "project_c", from: 0 };

    expect(
      windowsNaming({ memberWindows: [WHOLE_A, DATED_B, outsider], projectIds: READERS }),
    ).toEqual([WHOLE_A, DATED_B]);
  });

  /** @scenario "A member window for a project the caller cannot read is dropped" */
  it("builds no predicate from a foreign window handed straight to the scope", () => {
    const datedA: LangWatchQLMemberWindow = { projectId: "project_a", from: SHARED_FROM };
    const outsider: LangWatchQLMemberWindow = { projectId: "project_c", from: 0 };

    const scoped = scope({
      sql: "SELECT count() FROM traces",
      memberWindows: [datedA, outsider],
      projectIds: READERS,
    });

    expect(scoped).not.toContain("project_c");
    expect(scoped).toContain(
      "(TenantId = 'project_a' AND " +
        `OccurredAt >= fromUnixTimestamp64Milli(toInt64(${SHARED_FROM})))`,
    );
  });

  /** @scenario "A project with no member window reads nothing once windows are given" */
  it("reads only the project whose window is given, never its windowless sibling", () => {
    expect(
      scope({ sql: "SELECT count() FROM traces", memberWindows: [WHOLE_A], projectIds: READERS }),
    ).toBe(
      "SELECT count() FROM (SELECT * FROM traces WHERE (TenantId IN ('project_a'))) AS traces",
    );
  });

  /** @scenario "A read whose every member window is dropped reads nothing" */
  it.each([
    ["traces", ""],
    ["gateway_budgets", keptOnce(["GatewayBudgetId"])],
  ])(
    "reads nothing from %s when every window names a project outside the caller's",
    (view, kept) => {
      expect(
        scope({
          sql: `SELECT count() FROM ${view}`,
          memberWindows: [{ projectId: "project_c", from: 0 }],
          projectIds: READERS,
        }),
      ).toBe(`SELECT count() FROM (SELECT * FROM ${view} WHERE 0${kept}) AS ${view}`);
    },
  );
});

describe("scopeLangWatchQL over several projects", () => {
  const READERS = ["project_a", "project_b"];
  const BUDGETS_ONCE = `(SELECT * FROM gateway_budgets${keptOnce(["GatewayBudgetId"])})`;

  /** @scenario "A read over several projects keeps one row per entity of a fanned-out view" */
  it("keeps one copy of each fanned-out row, with the caller's filter outside it", () => {
    expect(
      scope({
        sql: "SELECT count() FROM gateway_budgets AS b WHERE b.LimitUsd > 0",
        projectIds: READERS,
      }),
    ).toBe(`SELECT count() FROM ${BUDGETS_ONCE} AS b WHERE b.LimitUsd > 0`);
  });

  /** @scenario "A read over several projects keeps one row per entity of a fanned-out view" */
  it("reads a project-scoped view beside it as written", () => {
    expect(
      scope({
        sql: "SELECT count() FROM topics UNION ALL SELECT count() FROM ingestion_sources",
        projectIds: READERS,
      }),
    ).toBe(
      "SELECT count() FROM topics UNION ALL SELECT count() FROM (SELECT * FROM ingestion_sources" +
        `${keptOnce(["IngestionSourceId"])}) AS ingestion_sources`,
    );
  });

  /** @scenario "A read over several projects keeps one row per entity of a fanned-out view" */
  it("keys a view named by more than one column on the whole key", () => {
    const budgets = VIEWS.find((view) => view.name === "gateway_budgets");
    if (!budgets?.postgres) throw new Error("gateway_budgets is not a PostgreSQL view");
    const shares: LangWatchQLViewDefinition = {
      ...budgets,
      name: "budget_shares",
      postgres: { ...budgets.postgres, entityKeyColumns: ["GatewayBudgetId", "ScopeId"] },
    };

    expect(
      scopeLangWatchQL({
        sql: "SELECT count() FROM budget_shares",
        database: "analytics",
        views: [...VIEWS, shares],
        projectIds: READERS,
      }),
    ).toBe(
      "SELECT count() FROM (SELECT * FROM budget_shares" +
        `${keptOnce(["GatewayBudgetId", "ScopeId"])}) AS budget_shares`,
    );
  });

  it("refuses a fanned-out view whose key is not a plain column name", () => {
    const budgets = VIEWS.find((view) => view.name === "gateway_budgets");
    if (!budgets?.postgres) throw new Error("gateway_budgets is not a PostgreSQL view");
    const tampered: LangWatchQLViewDefinition = {
      ...budgets,
      name: "tampered_budgets",
      postgres: { ...budgets.postgres, entityKeyColumns: ["Id`; DROP"] },
    };

    expect(() =>
      scopeLangWatchQL({
        sql: "SELECT count() FROM tampered_budgets",
        database: "analytics",
        views: [...VIEWS, tampered],
        projectIds: READERS,
      }),
    ).toThrow(/column must match/);
  });

  /** @scenario "A multi-project read of a fanned-out view that no longer parses is refused" */
  it("refuses a statement that no longer parses instead of skipping the collapse", () => {
    const sql = "SELECT count() FROM gateway_budgets WHERE (";

    expect(() => scope({ sql, projectIds: READERS })).toThrow(/no longer parses/);
  });

  /** @scenario "A single-project read of a fanned-out view carries no collapse" */
  it.each([[["project_a"]], [["project_a", "project_a"]]])(
    "reads a fanned-out view as written for the one project in %j",
    (projectIds) => {
      const sql = "SELECT count() FROM gateway_budgets";

      expect(scope({ sql, projectIds })).toBe(sql);
    },
  );

  /** @scenario "A WITH name spelt like a narrowed view is refused" */
  it("refuses a WITH name that would hide a fanned-out view from the collapse", () => {
    const sql =
      "SELECT count() FROM analytics.gateway_budgets " +
      "WHERE 1 IN (WITH gateway_budgets AS (SELECT 1 AS n) SELECT n FROM gateway_budgets)";

    const refusal = captureRefusal(() => scope({ sql, projectIds: READERS }));

    expect(refusal).toBeInstanceOf(LangWatchQLShadowedViewError);
    expect((refusal as LangWatchQLShadowedViewError).meta).toEqual({ names: ["gateway_budgets"] });
  });
});
