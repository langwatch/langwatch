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
  return {
    engine: "ReplacingMergeTree",
    createQuery: "",
    dependentViews: [],
    columns: [column("TenantId"), column("Id"), column("UpdatedAt", "DateTime64(3)")],
    ...overrides,
  };
}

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

    /** @scenario "The copy plan reads each table's fate from the catalogue" */
    it("skips goose's history and the LangWatchQL key map", () => {
      expect(plans.get("goose_db_version")?.action).toBe("skip");
      expect(plans.get("lwql_api_key_tenant_map")?.action).toBe("skip");
    });

    /** @scenario "The copy plan reads each table's fate from the catalogue" */
    it("marks a table with dependent views as not repeatable", () => {
      expect(plans.get("trace_summaries")).toMatchObject({ repeatable: false });
      expect(plans.get("stored_objects")).toMatchObject({ repeatable: true });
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
        expect.stringContaining("while its writes are paused"),
      );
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
