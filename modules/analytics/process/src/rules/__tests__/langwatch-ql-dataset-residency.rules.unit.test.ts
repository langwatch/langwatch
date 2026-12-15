/**
 * Which PostgreSQL-resident dataset a statement names, whatever the route database's case.
 * @see specs/lwql/isolation.feature
 */
import { describe, expect, it } from "vitest";

import { detectPostgresResidentDataset } from "../langwatch-ql-dataset-residency.rules.ts";
import { LWQL_VIEW_CATALOG } from "../lwql-view-catalog.rules.ts";

describe("detectPostgresResidentDataset", () => {
  describe("given a route database with upper-case letters", () => {
    /** @scenario "A pushed organisation's statement naming a PostgreSQL-resident dataset is refused by name" */
    it("names the dataset the walk recorded under the lower-cased database", () => {
      expect(
        detectPostgresResidentDataset({
          tables: ["analytics.annotations"],
          views: LWQL_VIEW_CATALOG,
          database: "Analytics",
        }),
      ).toBe("annotations");
    });
  });

  describe("given a statement over ClickHouse-resident views only", () => {
    it("names none", () => {
      expect(
        detectPostgresResidentDataset({
          tables: ["analytics.trace_metrics"],
          views: LWQL_VIEW_CATALOG,
          database: "analytics",
        }),
      ).toBeUndefined();
    });
  });
});
