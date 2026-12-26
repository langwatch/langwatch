/**
 * The statements a move repeats on the other server, limited to one organization.
 * Spec: specs/private-dataplane/clickhouse-live-switch.feature
 */
import { describe, expect, it } from "vitest";

import { limitedToTenants } from "../organization-copy.sql.ts";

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
});
