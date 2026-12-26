/**
 * The statements a move repeats on the other server, limited to one organization.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { describe, expect, it } from "vitest";

import { deletedBy, isOfOnePartition, limitedToTenants } from "../organization-copy.sql.ts";

const TENANTS = "AND `TenantId` IN {tenants:Array(String)}";

describe("given a statement the old server ran", () => {
  /** @scenario "A repeated delete reaches the rows of one organization alone" */
  it.each([
    ["DELETE WHERE TraceId = 'x'", "DELETE WHERE (TraceId = 'x')"],
    ["(DELETE WHERE A = 1 OR B = 2)", "DELETE WHERE (A = 1 OR B = 2)"],
    ["(DELETE WHERE (A = 1) OR (B = 2))", "DELETE WHERE ((A = 1) OR (B = 2))"],
    [
      "UPDATE Note = 'a WHERE b', `WHERE` = (SELECT 1 WHERE 1) WHERE Id = '\\'WHERE'",
      "UPDATE Note = 'a WHERE b', `WHERE` = (SELECT 1 WHERE 1) WHERE (Id = '\\'WHERE')",
    ],
  ])("keeps %s to the organization's rows", (command, limited) => {
    expect(limitedToTenants({ command, tenantColumn: "TenantId" })).toBe(`${limited} ${TENANTS}`);
  });

  it("refuses one with no condition of its own", () => {
    expect(() =>
      limitedToTenants({ command: "UPDATE A = (SELECT 1 WHERE 1)", tenantColumn: "TenantId" }),
    ).toThrow("no condition");
  });

  /** @scenario "A row written to the old server after the switch is brought over" */
  it.each([
    ["(DELETE WHERE TraceId = 'WHERE )')", "TraceId = 'WHERE )'"],
    ["DELETE IN PARTITION '202652' WHERE TraceId = 'a'", "TraceId = 'a'"],
    ["(UPDATE _row_exists = 0 WHERE (a = 1) AND (b = 2))", "(a = 1) AND (b = 2)"],
    ["(UPDATE `_row_exists` = 0 WHERE 1)", "1"],
    ["(UPDATE _retention_days = 0 WHERE TraceId = 'a')", undefined],
    ["(MATERIALIZE COLUMN x)", undefined],
  ])("reads which rows %s took", (command, condition) => {
    expect(deletedBy({ command })).toBe(condition);
  });

  /** @scenario "A delete of one partition on the new server keeps late rows of its table out" */
  it.each([
    ["(DELETE IN PARTITION ID '202652' WHERE TraceId = 'a')", true],
    ["UPDATE _row_exists = 0 IN PARTITION 202652 WHERE TraceId = 'a'", true],
    ["(DELETE WHERE TraceId = 'IN PARTITION 1')", false],
  ])("tells whether %s keeps to one partition", (command, isOfOne) => {
    expect(isOfOnePartition({ command })).toBe(isOfOne);
  });
});
