/**
 * The provisioning SQL for a view's tenant column and for a two-table view, pinned as text: a
 * policy on the wrong column or an ungranted predicate column is not a syntax error.
 * @see ../../langwatch-ql/__tests__/catalog-view-join.integration.test.ts (over ClickHouse)
 * @see specs/lwql/api.feature
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { pickLwqlViewByName } from "../../../../rules/lwql-view-catalog.rules.ts";
import { LangWatchQLAccessModelDefinitionService } from "../../../../services/langwatch-ql-access-model-definition.service.ts";
import {
  LangWatchQLAccessModelService,
  type LangWatchQLNames,
} from "../../../../services/langwatch-ql-access-model.service.ts";
import type { LangWatchQLViewDefinition } from "../../../../services/langwatch-ql-catalog-shapes.service.ts";
import { LWQL_SOURCE_ALIAS } from "../../../lwql-catalogue/rules/lwql-source-alias.rules.ts";
import { LangWatchQLViewProvisioningService } from "../langwatch-ql-view-provisioning.service.ts";
import {
  LangWatchQLViewStatementsService,
  SHIPPED_LWQL_DEDUP,
} from "../langwatch-ql-view-statements.service.ts";
import { LangWatchQLViewTwinStatementsService } from "../langwatch-ql-view-twin-statements.service.ts";

const accessModel = LangWatchQLAccessModelService.create();
const viewProvisioning = LangWatchQLViewProvisioningService.create();
const viewStatements = LangWatchQLViewStatementsService.create();
const twinStatements = LangWatchQLViewTwinStatementsService.create();
const accessModelDefinition = LangWatchQLAccessModelDefinitionService.create();

/** The views plus the access model's policies and grants, as a SQL-mode boot runs them. */
function fullSetup(input: Parameters<typeof viewProvisioning.setupStatements>[0]): string[] {
  const definition = accessModelDefinition.build({
    names: input.names,
    passwordSha256Hex: "a".repeat(64),
    namedCollection: {
      collection: "c",
      host: "h",
      port: 5432,
      database: "d",
      user: "u",
      password: "p",
    },
    sourceDatabase: input.sourceDatabase,
    ...(input.views ? { views: input.views } : {}),
  });
  return [
    ...viewProvisioning.setupStatements(input),
    ...accessModelDefinition.renderDdl(definition),
  ];
}

const SOURCE_DATABASE = "langwatch";

/** The names the snapshot fixture was captured under (`lwqlNamesForSuite("snap")`). */
const SNAPSHOT_NAMES: LangWatchQLNames = {
  database: "lwql_snap",
  restrictedUser: "lwql_snap_reader",
  settingsProfile: "lwql_snap_profile",
  keyMapTable: "api_key_tenants",
  tenantSetting: "custom_api_key_hash",
};

const NAMES: LangWatchQLNames = {
  database: "langwatch",
  restrictedUser: "langwatch_lwql",
  settingsProfile: "lwql_restricted",
  keyMapTable: "lwql_api_key_tenant_map",
  tenantSetting: "custom_api_key_hash",
};

/** A dataset whose source names the project column `project_id`, published as `TenantId`. */
const PROJECT_ID_VIEW: LangWatchQLViewDefinition = {
  name: "scratch_objects",
  sourceTable: "scratch_objects",
  description: "A synthetic project_id-keyed dataset for the row-policy proof.",
  gates: [],
  grain: "one row per (project_id, ObjectId)",
  grainColumns: ["TenantId", "ObjectId"],
  joinKeys: ["TenantId"],
  timeColumn: "CreatedAt",
  freshness: "seconds",
  tenantColumn: "project_id",
  dedup: { strategy: "none", keyColumns: ["TenantId", "ObjectId"] },
  columns: [
    {
      name: "TenantId",
      type: "String",
      description: "Owning project.",
      gates: [],
      sourceColumns: ["project_id"],
    },
    {
      name: "ObjectId",
      type: "String",
      description: "Stored object id.",
      gates: [],
      sourceColumns: ["ObjectId"],
    },
  ],
};

const TENANT_ID_VIEW: LangWatchQLViewDefinition = {
  ...PROJECT_ID_VIEW,
  name: "scratch_traces",
  sourceTable: "scratch_traces",
  tenantColumn: undefined,
  columns: [
    {
      name: "TenantId",
      type: "String",
      description: "Owning project.",
      gates: [],
      sourceColumns: ["TenantId"],
    },
    {
      name: "ObjectId",
      type: "String",
      description: "Stored object id.",
      gates: [],
      sourceColumns: ["ObjectId"],
    },
  ],
};

/** `join_left` joined to `join_right` on `Key`, with a pre-filter and a column from each side. */
const JOIN_VIEW: LangWatchQLViewDefinition = {
  name: "join_probe",
  sourceTable: "join_left",
  description: "probe: a left table joined to a right table",
  gates: [],
  grain: "one left row",
  grainColumns: ["TenantId", "Key"],
  joinKeys: [],
  timeColumn: "OccurredAt",
  freshness: "test",
  dedup: { keyColumns: ["TenantId", "Key"], strategy: "none" },
  where: `${LWQL_SOURCE_ALIAS}.\`LeftVal\` != ''`,
  whereSourceColumns: ["LeftVal"],
  join: {
    table: "join_right",
    alias: "jr",
    kind: "INNER",
    on: `${LWQL_SOURCE_ALIAS}.\`Key\` = jr.\`Key\``,
    onSourceColumns: { primary: ["Key"], joined: ["Key"] },
    sourceColumns: ["TenantId", "Key", "RightVal"],
  },
  columns: [
    {
      name: "TenantId",
      type: "String",
      description: "tenant",
      gates: [],
      sourceColumns: ["TenantId"],
    },
    { name: "Key", type: "String", description: "join key", gates: [], sourceColumns: ["Key"] },
    {
      name: "LeftVal",
      type: "String",
      description: "value from the left table",
      gates: [],
      sourceColumns: ["LeftVal"],
    },
    {
      name: "RightVal",
      type: "String",
      description: "value from the right (joined) table",
      gates: [],
      sourceColumns: [],
      expression: (_source, joined) => (joined ? joined("RightVal") : "NULL"),
    },
  ],
};

const JOIN_RIGHT = {
  table: "join_right",
  alias: "jr",
  kind: "INNER",
  on: `${LWQL_SOURCE_ALIAS}.\`Key\` = jr.\`Key\``,
  onSourceColumns: { primary: ["Key"], joined: ["Key"] },
  sourceColumns: ["TenantId", "Key", "RightVal"],
} as const;

const joinPrivilege = "SELECT(`TenantId`, `Key`, `RightVal`) ON langwatch.join_right";
const joinGrant = `GRANT ${joinPrivilege} TO ${SNAPSHOT_NAMES.restrictedUser}`;

describe("given a dataset whose source names its project column project_id", () => {
  describe("when the source tables are derived from the catalog", () => {
    it("carries project_id as that source's tenant column", () => {
      const [table] = viewProvisioning.sourceTables({
        names: NAMES,
        sourceDatabase: NAMES.database,
        views: [PROJECT_ID_VIEW],
      });

      expect(table?.table).toBe("scratch_objects");
      expect(table?.tenantColumn).toBe("project_id");
    });

    it("keeps TenantId as the default for a source that declares none", () => {
      const [table] = viewProvisioning.sourceTables({
        names: NAMES,
        sourceDatabase: NAMES.database,
        views: [TENANT_ID_VIEW],
      });

      expect(table?.tenantColumn).toBe("TenantId");
    });
  });

  describe("when the row policy is rendered", () => {
    const policyFor = (view: LangWatchQLViewDefinition): string => {
      const [lwqlTable] = viewProvisioning.sourceTables({
        names: NAMES,
        sourceDatabase: NAMES.database,
        views: [view],
      });
      if (!lwqlTable) throw new Error(`no source table for ${view.name}`);

      return accessModel.rowPolicyStatement({ names: NAMES, lwqlTable });
    };

    it("filters project_id, not the literal TenantId", () => {
      const statement = policyFor(PROJECT_ID_VIEW);

      expect(statement).toContain("ON langwatch.scratch_objects");
      expect(statement).toContain(
        "USING project_id IN (SELECT any(TenantId) FROM langwatch.lwql_api_key_tenant_map",
      );
      expect(statement).not.toContain("USING TenantId IN");
    });

    it("filters TenantId for a source on the default column", () => {
      expect(policyFor(TENANT_ID_VIEW)).toContain("USING TenantId IN (SELECT any(TenantId)");
    });
  });
});

describe("given the shipped single-table catalog views", () => {
  const snapshot: Record<string, string> = JSON.parse(
    readFileSync(new URL("./fixtures/existing-view-sql.snapshot.json", import.meta.url), "utf8"),
  );

  describe("when each is rendered after the join fields were added", () => {
    for (const name of Object.keys(snapshot)) {
      it(`renders ${name} byte-for-byte as it did before`, () => {
        const view = pickLwqlViewByName(name);
        if (!view) throw new Error(`${name} is no longer in the catalog — the snapshot is stale`);
        const sql = viewStatements.viewStatement({
          names: SNAPSHOT_NAMES,
          sourceDatabase: SOURCE_DATABASE,
          view,
          dedup: SHIPPED_LWQL_DEDUP,
        });

        expect(sql).toBe(snapshot[name]);
        expect(sql).not.toContain(" JOIN ");
      });
    }
  });
});

describe("given a catalog view that joins a second table", () => {
  describe("when it is rendered", () => {
    const sql = viewStatements.viewStatement({
      names: SNAPSHOT_NAMES,
      sourceDatabase: SOURCE_DATABASE,
      view: JOIN_VIEW,
      dedup: SHIPPED_LWQL_DEDUP,
    });

    it("emits the JOIN clause over the joined table with the ON predicate", () => {
      expect(sql).toContain("INNER JOIN langwatch.join_right AS jr ON src.`Key` = jr.`Key`");
    });

    it("reads the joined-side column through the join alias", () => {
      expect(sql).toContain("jr.`RightVal` AS `RightVal`");
      expect(sql).toContain("src.`LeftVal` AS `LeftVal`");
    });

    it("applies the pre-filter as a WHERE clause", () => {
      expect(sql).toContain("WHERE src.`LeftVal` != ''");
    });
  });

  describe("when its source tables are enumerated for the row policy", () => {
    it("lists both the primary and the joined table, each on the default tenant column", () => {
      const tables = viewProvisioning.sourceTables({
        names: SNAPSHOT_NAMES,
        sourceDatabase: SOURCE_DATABASE,
        views: [JOIN_VIEW],
      });

      expect(tables.map((table) => table.table).toSorted()).toEqual(["join_left", "join_right"]);
      for (const table of tables) {
        expect(table.tenantColumn).toBe("TenantId");
        expect(table.database).toBe(SOURCE_DATABASE);
      }
    });
  });

  describe("when the joined-side grant is built", () => {
    it("grants exactly the join's declared source columns on the joined table", () => {
      expect(
        viewStatements.buildJoinSourceColumnGrantStatement({
          names: SNAPSHOT_NAMES,
          sourceDatabase: SOURCE_DATABASE,
          view: JOIN_VIEW,
        }),
      ).toBe(joinGrant);
    });

    it("returns nothing for a single-table view", () => {
      const traces = pickLwqlViewByName("traces");
      if (!traces) throw new Error("traces is not in the catalog");

      expect(
        viewStatements.buildJoinSourceColumnGrantStatement({
          names: SNAPSHOT_NAMES,
          sourceDatabase: SOURCE_DATABASE,
          view: traces,
        }),
      ).toBeUndefined();
    });
  });

  describe("when the full setup is generated", () => {
    const statements = fullSetup({
      names: SNAPSHOT_NAMES,
      sourceDatabase: SOURCE_DATABASE,
      views: [JOIN_VIEW],
      dedup: SHIPPED_LWQL_DEDUP,
    });

    it("creates a row policy for both physical tables", () => {
      for (const table of ["join_left", "join_right"]) {
        const policy = statements.find((statement) =>
          statement.startsWith(
            `CREATE ROW POLICY OR REPLACE ${table}_tenant ON ${SOURCE_DATABASE}.${table}\n`,
          ),
        );
        expect(policy, `${table} has no row policy`).toBeDefined();
        expect(policy).toContain("TenantId IN (SELECT any(TenantId)");
      }
    });

    it("grants the joined side alongside the primary", () => {
      const grant = statements.find((statement) => statement.startsWith("GRANT "));
      expect(grant).toContain(`${joinPrivilege},\n`);
      expect(grant).toMatch(/ ON langwatch\.join_left(,|\n)/);
    });
  });
});

describe("given a view whose predicate reads columns no projection does", () => {
  const predicateOnlyView: LangWatchQLViewDefinition = {
    ...JOIN_VIEW,
    name: "predicate_probe",
    where: `${LWQL_SOURCE_ALIAS}.\`Kind\` = 'x'`,
    whereSourceColumns: ["Kind"],
    join: {
      ...JOIN_RIGHT,
      on: `${LWQL_SOURCE_ALIAS}.\`Key\` = jr.\`Key\` AND jr.\`RightKind\` = 'y'`,
      onSourceColumns: { primary: ["Key"], joined: ["Key", "RightKind"] },
    },
  };

  it("grants the where-only column on the primary table", () => {
    expect(
      viewStatements.sourceColumnGrantStatement({
        names: SNAPSHOT_NAMES,
        sourceDatabase: SOURCE_DATABASE,
        view: predicateOnlyView,
      }),
    ).toContain("`Kind`");
  });

  it("grants the on-only column on the joined table", () => {
    expect(
      viewStatements.buildJoinSourceColumnGrantStatement({
        names: SNAPSHOT_NAMES,
        sourceDatabase: SOURCE_DATABASE,
        view: predicateOnlyView,
      }),
    ).toContain("`RightKind`");
  });
});

describe("given a predicate declared without its source columns", () => {
  const render = (view: LangWatchQLViewDefinition) => () =>
    viewStatements.viewStatement({
      names: SNAPSHOT_NAMES,
      sourceDatabase: SOURCE_DATABASE,
      view,
      dedup: SHIPPED_LWQL_DEDUP,
    });

  it("refuses a where with no whereSourceColumns", () => {
    expect(render({ ...JOIN_VIEW, name: "bad_where", whereSourceColumns: undefined })).toThrow(
      /whereSourceColumns/,
    );
  });

  it("refuses a join with no onSourceColumns", () => {
    expect(
      render({
        ...JOIN_VIEW,
        name: "bad_join",
        join: { ...JOIN_RIGHT, onSourceColumns: undefined },
      }),
    ).toThrow(/onSourceColumns/);
  });
});

describe("given a view joining a project_id-keyed fact table", () => {
  const projectScopedJoin: LangWatchQLViewDefinition = {
    ...JOIN_VIEW,
    name: "join_tenant_probe",
    where: undefined,
    whereSourceColumns: undefined,
    join: {
      ...JOIN_RIGHT,
      table: "project_scoped_right",
      sourceColumns: ["project_id", "Key", "RightVal"],
      tenantColumn: "project_id",
    },
  };

  describe("when its source tables are enumerated for the row policy", () => {
    it("polices the primary on TenantId and the joined table on project_id", () => {
      const byName = new Map(
        viewProvisioning
          .sourceTables({
            names: NAMES,
            sourceDatabase: SOURCE_DATABASE,
            views: [projectScopedJoin],
          })
          .map((table) => [table.table, table.tenantColumn]),
      );

      expect(byName.get("join_left")).toBe("TenantId");
      expect(byName.get("project_scoped_right")).toBe("project_id");
    });
  });

  describe("when the full setup is generated", () => {
    it("emits the joined table's row policy filtering project_id", () => {
      const expected = accessModel.rowPolicyStatement({
        names: NAMES,
        lwqlTable: {
          table: "project_scoped_right",
          tenantColumn: "project_id",
          database: SOURCE_DATABASE,
        },
      });

      expect(
        fullSetup({
          names: NAMES,
          sourceDatabase: SOURCE_DATABASE,
          views: [projectScopedJoin],
          dedup: SHIPPED_LWQL_DEDUP,
        }),
      ).toContain(expected);
      expect(expected).toContain("project_id IN (SELECT any(TenantId)");
    });
  });

  describe("when the join declares no tenant column", () => {
    it("falls back to the default TenantId", () => {
      const joined = viewProvisioning
        .sourceTables({
          names: NAMES,
          sourceDatabase: SOURCE_DATABASE,
          views: [{ ...projectScopedJoin, join: { ...JOIN_RIGHT, table: "project_scoped_right" } }],
        })
        .find((table) => table.table === "project_scoped_right");

      expect(joined?.tenantColumn).toBe("TenantId");
    });
  });
});

/** The views the stock widgets read, deduplicated in sort-key order instead of with FINAL. */
describe("given the views pinned to latest-in-order", () => {
  const render = (name: string) => {
    const view = pickLwqlViewByName(name);
    if (!view) throw new Error(`${name} is not in the catalog`);
    return viewStatements.viewStatement({
      names: NAMES,
      sourceDatabase: SOURCE_DATABASE,
      view,
      dedup: SHIPPED_LWQL_DEDUP,
    });
  };

  /** @scenario "The views the stock widgets read keep each row's latest version without FINAL" */
  it.each([
    "trace_metrics",
    "traces",
    "evaluations",
    "simulations",
    "experiment_run_results",
    "experiment_items",
    "simulation_trace_metrics",
    "gateway_request_spend",
  ])("renders %s newest version first, one row per sort key", (name) => {
    const sql = render(name);

    expect(sql).not.toContain("FINAL");
    expect(sql).toMatch(/ORDER BY [^\n]+ DESC\n {2}LIMIT 1 BY /);
    expect(sql).toContain(`\n) AS ${LWQL_SOURCE_ALIAS}`);
  });

  /** @scenario "A floored twin of a latest-in-order view reads the source from its bound before LIMIT 1 BY" */
  it("floors trace_metrics' read of trace_analytics on OccurredAt before LIMIT 1 BY", () => {
    const view = pickLwqlViewByName("trace_metrics");
    if (!view) throw new Error("trace_metrics is not in the catalog");
    const twins = twinStatements.flooredViewStatements({
      names: NAMES,
      sourceDatabase: SOURCE_DATABASE,
      view,
      dedup: SHIPPED_LWQL_DEDUP,
    });

    expect(twins).toHaveLength(1);
    expect(twins[0]).toMatch(/^CREATE OR REPLACE VIEW langwatch\.trace_metrics__floor\n/);
    expect(twins[0]).toContain(
      "  FROM langwatch.trace_analytics\n" +
        "  WHERE `OccurredAt` >= {lwql_floor:DateTime64(3)}\n" +
        "  ORDER BY ",
    );
    expect(render("trace_metrics")).not.toContain("lwql_floor");
  });

  /** @scenario "A floored twin of a latest-in-order view reads the source from its bound before LIMIT 1 BY" */
  it("provisions no twin for a latest-in-order view whose dedup declares no floor column", () => {
    const unfloored: LangWatchQLViewDefinition = {
      ...PROJECT_ID_VIEW,
      name: "scratch_versions",
      sourceTable: "scratch_versions",
      tenantColumn: "TenantId",
      dedup: {
        strategy: "latest-in-order",
        keyColumns: ["TenantId", "ObjectId"],
        versionColumn: "UpdatedAt",
      },
      columns: [
        ...PROJECT_ID_VIEW.columns.map((column) => ({
          ...column,
          sourceColumns: [column.name],
        })),
        {
          name: "UpdatedAt",
          type: "DateTime64(3)",
          description: "When this version was written.",
          gates: [],
          sourceColumns: ["UpdatedAt"],
        },
      ],
    };

    expect(
      twinStatements.flooredViewStatements({
        names: NAMES,
        sourceDatabase: SOURCE_DATABASE,
        view: unfloored,
        dedup: SHIPPED_LWQL_DEDUP,
      }),
    ).toEqual([]);
  });

  it("orders trace_metrics by its whole sort key and breaks a version tie on Version", () => {
    const sql = render("trace_metrics");

    expect(sql).toContain(
      "ORDER BY `TenantId`, `OccurredAt`, `TraceId`, `UpdatedAt` DESC, `Version` DESC\n" +
        "  LIMIT 1 BY `TenantId`, `OccurredAt`, `TraceId`",
    );
  });

  /** @scenario "span_metrics reads its map projection with no dedup" */
  it("reads span_metrics' table plainly, with no FINAL and no LIMIT 1 BY", () => {
    const sql = render("span_metrics");

    expect(sql).toContain(`span_analytics AS ${LWQL_SOURCE_ALIAS}`);
    expect(sql).not.toContain("FINAL");
    expect(sql).not.toContain("LIMIT 1 BY");
  });

  it("grants the tie-break column the view reads only to pick a version", () => {
    const view = pickLwqlViewByName("trace_metrics");
    if (!view) throw new Error("trace_metrics is not in the catalog");

    expect(viewStatements.grantedSourceColumns(view)).toContain("Version");
  });

  /** @scenario "Every other view keeps the shipped FINAL" */
  it("keeps FINAL on a view the stock widgets do not read", () => {
    expect(render("spans")).toContain("langwatch.stored_spans AS src FINAL");
  });

  /** @scenario "A spans read bounded below on StartTime merges only the versions from it" */
  it("floors spans' FINAL read of stored_spans on StartTime in PREWHERE, before the merge", () => {
    const view = pickLwqlViewByName("spans");
    if (!view) throw new Error("spans is not in the catalog");
    const twins = twinStatements.flooredViewStatements({
      names: NAMES,
      sourceDatabase: SOURCE_DATABASE,
      view,
      dedup: SHIPPED_LWQL_DEDUP,
    });

    expect(twins).toHaveLength(1);
    expect(twins[0]).toMatch(/^CREATE OR REPLACE VIEW langwatch\.spans__floor\n/);
    expect(twins[0]).toContain(
      `FROM langwatch.stored_spans AS ${LWQL_SOURCE_ALIAS} FINAL\n` +
        `PREWHERE ${LWQL_SOURCE_ALIAS}.\`StartTime\` >= {lwql_floor:DateTime64(3)}\nWHERE `,
    );
    expect(render("spans")).not.toContain("PREWHERE");
  });
});

/** Its grain is the whole sort key, so it takes the shipped FINAL (ADR-082, 2026-12-15). */
describe("given metric_points, whose grain is its source's whole sort key", () => {
  const view = pickLwqlViewByName("metric_points");
  if (!view) throw new Error("metric_points is not in the catalog");
  const input = { names: NAMES, sourceDatabase: SOURCE_DATABASE, view, dedup: SHIPPED_LWQL_DEDUP };
  const inTuple = "max(`DedupVersion`)";

  /** @scenario "metric_points reads FINAL, and its floored twin floors before the merge" */
  it("reads metric_data_points with FINAL and no IN subquery", () => {
    const sql = viewStatements.viewStatement(input);

    expect(sql).toContain(`FROM langwatch.metric_data_points AS ${LWQL_SOURCE_ALIAS} FINAL`);
    expect(sql).not.toContain(inTuple);
  });

  /** @scenario "metric_points reads FINAL, and its floored twin floors before the merge" */
  it("floors its twin's FINAL read on TimeUnixMs in PREWHERE, before the merge", () => {
    const twins = twinStatements.flooredViewStatements(input);

    expect(twins).toHaveLength(1);
    expect(twins[0]).toMatch(/^CREATE OR REPLACE VIEW langwatch\.metric_points__floor\n/);
    expect(twins[0]).toContain(
      `FROM langwatch.metric_data_points AS ${LWQL_SOURCE_ALIAS} FINAL\n` +
        `PREWHERE ${LWQL_SOURCE_ALIAS}.\`TimeUnixMs\` >= {lwql_floor:DateTime64(3)}`,
    );
    expect(twins[0]).not.toContain(inTuple);
  });
});

describe("given the views over trace_evaluation_analytics", () => {
  const viewNamed = (name: string) => {
    const view = pickLwqlViewByName(name);
    if (!view) throw new Error(`${name} is not in the catalog`);
    return view;
  };
  const render = (view: LangWatchQLViewDefinition) =>
    viewStatements.viewStatement({
      names: NAMES,
      sourceDatabase: SOURCE_DATABASE,
      view,
      dedup: SHIPPED_LWQL_DEDUP,
    });
  const twins = (view: LangWatchQLViewDefinition) =>
    twinStatements.flooredViewStatements({
      names: NAMES,
      sourceDatabase: SOURCE_DATABASE,
      view,
      dedup: SHIPPED_LWQL_DEDUP,
    });
  const metrics = viewNamed("trace_evaluation_metrics");
  const checks = viewNamed("trace_evaluation_checks");
  const sign = `${LWQL_SOURCE_ALIAS}.\`Sign\``;
  // Removed traces leave before the grouping (ADR-217 §4), between the source read and GROUP BY.
  const removed = `\nWHERE (${LWQL_SOURCE_ALIAS}.\`TenantId\`, ifNull(${LWQL_SOURCE_ALIAS}.\`TraceId\`, '')) NOT IN (`;
  const grouped = "'restored')\nGROUP BY ";

  describe("when trace_evaluation_metrics is rendered", () => {
    const sql = render(metrics);
    const groupBy = sql.split("\nGROUP BY ")[1]?.split("\nHAVING ")[0] ?? "";

    /** @scenario "trace_evaluation_metrics keeps each evaluation's live revision without FINAL" */
    it("groups by every source column it reads, Revision included and Sign excluded", () => {
      const grouped = viewStatements
        .grantedSourceColumns(metrics)
        .filter((column) => column !== "Sign")
        .map((column) => `${LWQL_SOURCE_ALIAS}.\`${column}\``);

      expect(groupBy.split(", ").toSorted()).toEqual(grouped.toSorted());
      expect(groupBy).toContain(`${LWQL_SOURCE_ALIAS}.\`Revision\``);
    });

    /** @scenario "trace_evaluation_metrics keeps each evaluation's live revision without FINAL" */
    it("keeps a group whose signs sum above zero, reading its table with no FINAL", () => {
      expect(sql).toContain(
        "  FROM langwatch.trace_evaluation_analytics\n" + `) AS ${LWQL_SOURCE_ALIAS}${removed}`,
      );
      expect(sql).toContain(grouped);
      expect(sql.endsWith(`\nHAVING sum(${sign}) > 0`)).toBe(true);
      expect(sql).not.toContain("FINAL");
    });
  });

  describe("when trace_evaluation_checks is rendered", () => {
    const sql = render(checks);

    /** @scenario "trace_evaluation_checks counts the live evaluations per narrow grain" */
    it("groups by its grain, Source and TraceSource by the expressions they publish", () => {
      const source = (origin: string) =>
        `multiIf(ifNull(${LWQL_SOURCE_ALIAS}.\`${origin}\`, '') = '', 'application'`;

      expect(sql).toContain(
        `\nGROUP BY ${["TenantId", "TraceId", "OccurredAt", "TraceOccurredAt", "EvaluatorName", "Passed", "IsGuardrail"].map((column) => `${LWQL_SOURCE_ALIAS}.\`${column}\``).join(", ")}, ${source("Origin")}`,
      );
      expect(sql.split("\nGROUP BY ")[1]).toContain(source("TraceOrigin"));
      expect(sql).not.toContain("Revision");
    });

    /** @scenario "trace_evaluation_checks counts the live evaluations per narrow grain" */
    it("sums the signs into Evaluations and keeps a group only while they sum above zero", () => {
      expect(sql).toContain(`  sum(${sign}) AS \`Evaluations\``);
      expect(sql.endsWith(`\nHAVING sum(${sign}) > 0`)).toBe(true);
      expect(sql).not.toContain("FINAL");
    });
  });

  /** @scenario "A floored twin of a settled view reads the source from its bound before it groups" */
  it.each([metrics, checks])("floors $name's source read before the grouping", (view) => {
    const [twin] = twins(view);

    expect(twins(view)).toHaveLength(1);
    expect(twin).toMatch(new RegExp(`^CREATE OR REPLACE VIEW langwatch\\.${view.name}__floor\\n`));
    expect(twin).toContain(
      "  FROM langwatch.trace_evaluation_analytics\n" +
        "  WHERE `OccurredAt` >= {lwql_floor:DateTime64(3)}\n" +
        `) AS ${LWQL_SOURCE_ALIAS}${removed}`,
    );
    expect(twin).toContain(grouped);
  });

  /** @scenario "A settled view that declares no sign column is refused" */
  it("refuses a settled view that declares no sign column, by name", () => {
    const { signColumn: _sign, ...dedup } = metrics.dedup;

    expect(() => render({ ...metrics, dedup })).toThrow(
      /trace_evaluation_metrics cannot use settled/,
    );
  });

  /** @scenario "Sign and Revision are granted for the dedup and exposed nowhere" */
  it("grants Sign, and Revision where the view reads it, and exposes neither", () => {
    expect(viewStatements.grantedSourceColumns(metrics)).toEqual(
      expect.arrayContaining(["Sign", "Revision"]),
    );
    expect(viewStatements.grantedSourceColumns(checks)).toContain("Sign");
    const exposed = [metrics, checks].flatMap((view) => view.columns.map(({ name }) => name));
    expect(exposed).not.toContain("Sign");
    expect(exposed).not.toContain("Revision");
  });
});

describe("given PostgreSQL-resident views that repeat a row per project", () => {
  const render = (name: string) => {
    const view = pickLwqlViewByName(name);
    if (!view) throw new Error(`${name} is not in the catalog`);
    return viewStatements.viewStatement({
      names: NAMES,
      sourceDatabase: SOURCE_DATABASE,
      view,
      dedup: SHIPPED_LWQL_DEDUP,
    });
  };

  describe("when an organization-scoped view is rendered", () => {
    /** @scenario "A fanned-out view keeps one row per entity across the projects read" */
    it("keeps one row per budget, the lowest project's, after the tenant predicate", () => {
      const sql = render("gateway_budgets");

      const tenantAt = sql.indexOf("WHERE src.`TenantId` >=");
      expect(tenantAt).toBeGreaterThan(-1);
      expect(tenantAt).toBeLessThan(sql.indexOf("\nORDER BY"));
      expect(sql).toMatch(
        /\nORDER BY src\.`GatewayBudgetId`, src\.`TenantId`\nLIMIT 1 BY src\.`GatewayBudgetId`$/,
      );
    });
  });

  describe("when a team-scoped view is rendered", () => {
    /** @scenario "A fanned-out view keeps one row per entity across the projects read" */
    it("keeps one row per ingestion source", () => {
      expect(render("ingestion_sources")).toMatch(/\nLIMIT 1 BY src\.`IngestionSourceId`$/);
    });
  });

  describe("when a project-scoped view is rendered", () => {
    /** @scenario "A fanned-out view keeps one row per entity across the projects read" */
    it("reads its rows with no collapse", () => {
      const sql = render("topics");

      expect(sql).not.toContain("LIMIT 1 BY");
      expect(sql).not.toContain("ORDER BY");
    });
  });
});
