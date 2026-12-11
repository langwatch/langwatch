/**
 * One order picks a statement's server (routing driver) and its statement bound (client).
 * Spec: specs/private-dataplane/clickhouse-routing.feature
 */
import { describe, expect, it } from "vitest";

import { byStatementRoute, type StatementRouteKey } from "../routingDriver.ts";

const routeOf = (request: StatementRouteKey): string =>
  byStatementRoute({
    request,
    tenantSet: ({ tenantIds, organizationId }) =>
      `tenantSet:${tenantIds.join(",")}:${organizationId ?? "-"}`,
    organization: (organizationId) => `organization:${organizationId}`,
    shared: () => "shared",
    tenant: (tenantId) => `tenant:${tenantId}`,
  });

describe("byStatementRoute", () => {
  describe("given every combination a statement can name", () => {
    /** @scenario "The server and the statement bound are chosen in one order" */
    it.each([
      [{ tenantId: "p1", tenantIds: ["p1", "p2"], organizationId: "o1" }, "tenantSet:p1,p2:o1"],
      [{ tenantId: "p1", tenantIds: ["p1"] }, "tenantSet:p1:-"],
      [{ tenantId: "p1", organizationId: "o1" }, "organization:o1"],
      [{ tenantId: "", organizationId: "o1" }, "organization:o1"],
      [{ tenantId: "" }, "shared"],
      [{ tenantId: "p1" }, "tenant:p1"],
    ] satisfies [StatementRouteKey, string][])("routes %j by %s", (request, expected) => {
      expect(routeOf(request)).toBe(expected);
    });
  });
});
