/**
 * What the stores make of a route whose server kind cannot be read.
 * Spec: specs/private-dataplane/clickhouse-managed-server.feature
 */
import { describe, expect, it } from "vitest";

import { clickhouseRouteFamilyOf } from "../clickhouse-routes.ts";

const ROUTES = new Map([
  ["CLICKHOUSE_URL__acme__org_1", "https://managed.invalid:8443/langwatch"],
  ["CLICKHOUSE_URL__beta__org_2", "https://other.invalid:8443/langwatch"],
]);
const kinds = (value: string) =>
  new Map([
    ["CLICKHOUSE_SERVER_KIND__acme__org_1", value],
    ["CLICKHOUSE_SERVER_KIND__beta__org_2", "managed"],
  ]);

describe("given an organisation's own route and its server kind", () => {
  describe("when the kind cannot be read", () => {
    /** @scenario "The stores refuse a route whose server kind cannot be read" */
    it("refuses that route by the kind variable and serves the other", () => {
      const { routes, malformed } = clickhouseRouteFamilyOf(ROUTES, new Map(), kinds("Managed"));

      expect(malformed).toEqual([
        {
          organizationId: "org_1",
          variable: "CLICKHOUSE_SERVER_KIND__acme__org_1",
          label: "acme",
        },
      ]);
      expect(routes).toMatchObject([{ organizationId: "org_2", isManaged: true }]);
    });
  });

  describe("when the kind can be read", () => {
    /** @scenario "The stores refuse a route whose server kind cannot be read" */
    it("serves both routes", () => {
      const { routes, malformed } = clickhouseRouteFamilyOf(ROUTES, new Map(), kinds("managed"));

      expect(malformed).toEqual([]);
      expect(routes.map((route) => route.isManaged)).toEqual([true, true]);
    });
  });
});
