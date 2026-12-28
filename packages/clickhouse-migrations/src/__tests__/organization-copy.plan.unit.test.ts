/**
 * Each table's fate in an organization copy, read from the catalogue.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import { describe, expect, it } from "vitest";

import { planOrganizationCopy, type CopyCatalogueTable } from "../organization-copy.plan.ts";

function column(name: string, type = "String", defaultKind = "") {
  return { name, type, defaultKind };
}

function table(overrides: Partial<CopyCatalogueTable> & { name: string }): CopyCatalogueTable {
  const engine = overrides.engine ?? "ReplacingMergeTree";
  return {
    engine,
    createQuery:
      engine === "ReplacingMergeTree"
        ? `CREATE TABLE db.${overrides.name} (...) ENGINE = ReplacingMergeTree(UpdatedAt) ORDER BY Id`
        : "",
    dependentViews: [],
    columns: [column("TenantId"), column("Id"), column("UpdatedAt", "DateTime64(3)")],
    ...overrides,
  };
}

/** A source whose view sums into a rollup: copying a row twice would count it twice. */
const summed: CopyCatalogueTable[] = [
  table({ name: "ledger", dependentViews: ["totals_mv"] }),
  table({
    name: "totals",
    engine: "AggregatingMergeTree",
    columns: [column("TenantId"), column("Amount", "AggregateFunction(sum, UInt64)")],
  }),
  table({
    name: "totals_mv",
    engine: "MaterializedView",
    createQuery: "CREATE MATERIALIZED VIEW db.totals_mv TO db.totals AS SELECT 1",
  }),
];

const catalogue: CopyCatalogueTable[] = [
  table({ name: "trace_summaries", dependentViews: ["trace_summaries_id_index_mv"] }),
  table({ name: "trace_summaries_id_index", engine: "AggregatingMergeTree" }),
  table({
    name: "trace_summaries_id_index_mv",
    engine: "MaterializedView",
    createQuery:
      "CREATE MATERIALIZED VIEW langwatch.trace_summaries_id_index_mv TO langwatch.trace_summaries_id_index AS SELECT 1",
  }),
  table({
    name: "stored_objects",
    columns: [column("project_id"), column("id"), column("Hash", "String", "MATERIALIZED")],
  }),
  table({ name: "goose_db_version", engine: "MergeTree", columns: [column("version_id")] }),
  table({ name: "lwql_api_key_tenant_map", engine: "MergeTree" }),
  table({ name: "lwql_project_keys", engine: "ReplicatedMergeTree" }),
  table({ name: "lwql_project_keys_local", engine: "ReplicatedReplacingMergeTree" }),
  table({ name: "events", engine: "MergeTree", columns: [column("TenantId"), column("Id")] }),
];

describe("given a catalogue with tenant tables, a view and its target", () => {
  describe("when a full copy is planned", () => {
    const plans = new Map(
      planOrganizationCopy({ tables: catalogue, windowed: false }).map((plan) => [
        plan.table,
        plan,
      ]),
    );

    /** @scenario "The copy plan reads each table's fate from the catalogue" */
    it("copies each table with a tenant column, by that column", () => {
      expect(plans.get("trace_summaries")).toMatchObject({
        action: "copy",
        tenantColumn: "TenantId",
        timeColumn: null,
      });
      expect(plans.get("stored_objects")).toMatchObject({
        action: "copy",
        tenantColumn: "project_id",
        columns: ["project_id", "id"],
      });
    });

    /** @scenario "The copy plan reads each table's fate from the catalogue" */
    it("refills the view's target from the view and skips the view", () => {
      expect(plans.get("trace_summaries_id_index")).toMatchObject({
        action: "refill",
        view: "trace_summaries_id_index_mv",
        source: "trace_summaries",
      });
      expect(plans.get("trace_summaries_id_index_mv")?.action).toBe("skip");
    });

    /** @scenario "Excluding a view's target while its source is copied is refused" */
    it("refuses to exclude a view's target while its source is copied, and skips both when both are excluded", () => {
      const planWith = (excluded: string[]) =>
        new Map(
          planOrganizationCopy({ tables: catalogue, windowed: false, excluded }).map((plan) => [
            plan.table,
            plan,
          ]),
        );

      const targetOnly = planWith(["trace_summaries_id_index"]);
      const both = planWith(["trace_summaries", "trace_summaries_id_index"]);

      expect(targetOnly.get("trace_summaries_id_index")).toMatchObject({
        action: "blocked",
        reason: expect.stringContaining("exclude trace_summaries too"),
      });
      expect(both.get("trace_summaries_id_index")).toMatchObject({
        action: "skip",
        reason: "excluded by --exclude",
      });
    });

    /** @scenario "The copy plan reads each table's fate from the catalogue" */
    it("skips goose's history and every LangWatchQL key map", () => {
      expect(plans.get("goose_db_version")?.action).toBe("skip");
      expect(plans.get("lwql_api_key_tenant_map")?.action).toBe("skip");
      expect(plans.get("lwql_project_keys")?.action).toBe("skip");
      expect(plans.get("lwql_project_keys_local")?.action).toBe("skip");
    });

    /** @scenario "The copy plan reads each table's fate from the catalogue" */
    it("marks a versioned table repeatable only when its views count a repeated row once", () => {
      const ledger = planOrganizationCopy({ tables: summed, windowed: false })[0];

      expect(plans.get("trace_summaries")).toMatchObject({ repeatable: true });
      expect(plans.get("stored_objects")).toMatchObject({ repeatable: true });
      expect(plans.get("events")).toMatchObject({ repeatable: false });
      expect(ledger).toMatchObject({ table: "ledger", repeatable: false });
    });

    /** @scenario "The copy plan reads each table's fate from the catalogue" */
    it("reads the version column of a ReplicatedReplacingMergeTree after its Keeper arguments", () => {
      const [replicated] = planOrganizationCopy({
        windowed: false,
        tables: [
          table({
            name: "trace_summaries",
            engine: "ReplicatedReplacingMergeTree",
            createQuery:
              "CREATE TABLE db.trace_summaries (...) ENGINE = ReplicatedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}', UpdatedAt) ORDER BY Id",
          }),
        ],
      });
      const [unversioned] = planOrganizationCopy({
        windowed: false,
        tables: [
          table({
            name: "latest_only",
            engine: "ReplicatedReplacingMergeTree",
            createQuery:
              "CREATE TABLE db.latest_only (...) ENGINE = ReplicatedReplacingMergeTree('/clickhouse/tables/{uuid}/{shard}', '{replica}') ORDER BY Id",
          }),
        ],
      });

      expect(replicated).toMatchObject({ repeatable: true });
      expect(unversioned).toMatchObject({ repeatable: false });
    });

    /** @scenario "The copy plan reads each table's fate from the catalogue" */
    it("never calls a ReplacingMergeTree without a version column repeatable", () => {
      const [unversioned] = planOrganizationCopy({
        windowed: false,
        tables: [
          table({
            name: "latest_only",
            createQuery:
              "CREATE TABLE db.latest_only (...) ENGINE = ReplacingMergeTree ORDER BY Id",
          }),
        ],
      });

      expect(unversioned).toMatchObject({ repeatable: false });
    });
  });
});

describe("given a view reading a table with no tenant column", () => {
  describe("when the copy is planned", () => {
    /** @scenario "A view whose source table is not copied has its target copied" */
    it("copies the view's target like any other table", () => {
      const plans = planOrganizationCopy({
        windowed: false,
        tables: [
          table({ name: "raw", columns: [column("Id")], dependentViews: ["rollup_mv"] }),
          table({ name: "rollup", engine: "AggregatingMergeTree" }),
          table({
            name: "rollup_mv",
            engine: "MaterializedView",
            createQuery: "CREATE MATERIALIZED VIEW db.rollup_mv TO db.rollup AS SELECT 1",
          }),
        ],
      });

      expect(plans.find((plan) => plan.table === "rollup")?.action).toBe("copy");
      expect(plans.find((plan) => plan.table === "raw")).toMatchObject({
        action: "skip",
        reason: "no tenant column",
      });
    });
  });
});

describe("given a copy window", () => {
  const plans = new Map(
    planOrganizationCopy({ tables: catalogue, windowed: true }).map((plan) => [plan.table, plan]),
  );

  describe("when the copy is planned", () => {
    /** @scenario "A windowed copy filters each table by its write-time column" */
    it("filters each copied table by its first write-time column", () => {
      expect(plans.get("trace_summaries")).toMatchObject({
        action: "copy",
        timeColumn: "UpdatedAt",
      });
    });

    /** @scenario "A windowed copy refuses a table it cannot window and cannot repeat" */
    it("refuses a table with no write-time column that keeps repeats", () => {
      expect(plans.get("events")).toMatchObject({ action: "blocked" });
      expect(plans.get("events")).toHaveProperty(
        "reason",
        expect.stringContaining("while the route is still staged"),
      );
    });

    /** @scenario "A windowed copy filters each table by its write-time column" */
    it("never windows by the time an event happened", () => {
      const [repeatable, keepsRepeats] = planOrganizationCopy({
        windowed: true,
        tables: [
          table({
            name: "charges",
            columns: [column("TenantId"), column("EventOccurredAt", "DateTime64(3)")],
          }),
          table({
            name: "spend",
            engine: "MergeTree",
            columns: [column("TenantId"), column("OccurredAt", "DateTime64(3)")],
          }),
        ],
      });

      expect(repeatable).toMatchObject({ action: "copy", timeColumn: null, repeatable: true });
      expect(keepsRepeats).toMatchObject({ action: "blocked" });
    });

    /** @scenario "A windowed copy filters each table by its write-time column" */
    it("never windows by a nullable time or an aggregate state", () => {
      const [nullable, aggregate] = planOrganizationCopy({
        windowed: true,
        tables: [
          table({
            name: "cost_cells",
            columns: [
              column("TenantId"),
              column("RevisedAt", "Nullable(DateTime)"),
              column("UpdatedAt", "DateTime64(3)"),
            ],
          }),
          table({
            name: "metrics_rollup",
            engine: "AggregatingMergeTree",
            columns: [
              column("TenantId"),
              column("OccurredAt", "AggregateFunction(max, DateTime64(3))"),
            ],
          }),
        ],
      });

      expect(nullable).toMatchObject({ action: "copy", timeColumn: "UpdatedAt" });
      expect(aggregate).toMatchObject({ action: "blocked" });
    });

    /** @scenario "A delta copy to a staged server replaces the tables it cannot window" */
    it("replaces a table it cannot window when the target takes no writes and no view reads it", () => {
      const staged = new Map(
        planOrganizationCopy({
          windowed: true,
          targetTakesWrites: false,
          tables: [
            ...catalogue,
            table({
              name: "read_by_a_view",
              engine: "MergeTree",
              columns: [column("TenantId")],
              dependentViews: ["some_mv"],
            }),
          ],
        }).map((plan) => [plan.table, plan]),
      );

      expect(staged.get("events")).toMatchObject({
        action: "copy",
        replace: true,
        timeColumn: null,
      });
      expect(staged.get("trace_summaries")).toMatchObject({ action: "copy", replace: false });
      expect(staged.get("read_by_a_view")).toMatchObject({ action: "copy", replace: true });
    });

    /** @scenario "A delta copy to a staged server replaces the tables it cannot window" */
    it("empties a replaced table's view targets with it, so its views refill them once", () => {
      const staged = new Map(
        planOrganizationCopy({ windowed: true, targetTakesWrites: false, tables: summed }).map(
          (plan) => [plan.table, plan],
        ),
      );
      const live = new Map(
        planOrganizationCopy({ windowed: true, tables: summed }).map((plan) => [plan.table, plan]),
      );

      expect(staged.get("ledger")).toMatchObject({
        action: "copy",
        replace: true,
        clears: [{ table: "totals", tenantColumn: "TenantId" }],
      });
      expect(staged.get("totals")).toMatchObject({ action: "refill", cleared: true });
      expect(live.get("ledger")).toMatchObject({
        action: "copy",
        replace: false,
        timeColumn: "UpdatedAt",
      });
      expect(live.get("totals")).toMatchObject({ action: "refill", cleared: false });
    });

    /** @scenario "A windowed copy never windows a table whose rows cancel each other" */
    it("never windows a table whose rows cancel each other by Sign", () => {
      const collapsing = table({
        name: "trace_evaluation_analytics",
        engine: "VersionedCollapsingMergeTree",
      });
      const [live] = planOrganizationCopy({ windowed: true, tables: [collapsing] });
      const [staged] = planOrganizationCopy({
        windowed: true,
        targetTakesWrites: false,
        tables: [collapsing],
      });

      expect(live).toMatchObject({ action: "blocked" });
      expect(staged).toMatchObject({ action: "copy", replace: true, timeColumn: null });
    });

    /** @scenario "A live delta catches up from the base the last staged delta left" */
    it("catches a table up from its staged base on a live target, by its engine", () => {
      const rollup = table({
        name: "trace_analytics_rollup",
        engine: "AggregatingMergeTree",
        columns: [
          column("TenantId"),
          column("SpanCount", "SimpleAggregateFunction(sum, UInt64)"),
          column("LastAt", "SimpleAggregateFunction(max, DateTime64(3))"),
        ],
      });
      const counted = table({
        name: "counted_rollup",
        engine: "AggregatingMergeTree",
        columns: [column("TenantId"), column("Hits", "AggregateFunction(count)")],
      });
      const collapsing = table({
        name: "trace_evaluation_analytics",
        engine: "VersionedCollapsingMergeTree",
        columns: [column("TenantId"), column("Sign", "Int8"), column("Revision", "UInt64")],
      });
      const plans = new Map(
        planOrganizationCopy({
          windowed: true,
          stagedBases: [
            "trace_analytics_rollup",
            "counted_rollup",
            "trace_evaluation_analytics",
            "ledger",
          ],
          tables: [rollup, counted, collapsing, ...summed],
        }).map((plan) => [plan.table, plan]),
      );
      const withoutBase = planOrganizationCopy({ windowed: true, tables: [rollup] })[0];

      expect(plans.get("trace_analytics_rollup")).toMatchObject({
        action: "copy",
        catchUp: { kind: "negate-sums", sums: ["SpanCount"] },
        timeColumn: null,
      });
      expect(plans.get("trace_evaluation_analytics")).toMatchObject({
        catchUp: { kind: "negate-sign" },
      });
      expect(plans.get("ledger")).toMatchObject({ catchUp: { kind: "new-rows" } });
      expect(plans.get("counted_rollup")).toMatchObject({ action: "blocked" });
      expect(withoutBase).toMatchObject({ action: "blocked" });
    });

    /** @scenario "A windowed copy refuses a table it cannot window and cannot repeat" */
    it("copies a table that collapses repeats in full when it has no write-time column", () => {
      expect(plans.get("stored_objects")).toMatchObject({
        action: "copy",
        timeColumn: null,
        repeatable: true,
      });
    });
  });
});
