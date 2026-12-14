/**
 * A private route that names the shared server gets a statement bound of its own over the same
 * server, so boot warns about it. Spec: specs/private-dataplane/clickhouse-routing.feature
 */
import { describe, expect, it } from "vitest";

import { privateRoutesOnTheSharedServer } from "../clickhouse-routes.ts";

const sharedUrl = "http://writer:secret@clickhouse.shared:8123/langwatch";

describe("privateRoutesOnTheSharedServer", () => {
  describe("given a private route naming the shared server with other credentials", () => {
    /** @scenario "A private route that names the shared server is warned about at boot" */
    it("names that route", () => {
      const routes = [
        { organizationId: "org_same", url: "http://other:pw@clickhouse.shared:8123/langwatch" },
        { organizationId: "org_own", url: "http://u:p@clickhouse.org-own:8123/langwatch" },
      ];

      expect(
        privateRoutesOnTheSharedServer({ sharedUrl, routes }).map((r) => r.organizationId),
      ).toEqual(["org_same"]);
    });
  });

  describe("given a shared URL without a database and a route naming the default one", () => {
    /** @scenario "A private route that names the shared server is warned about at boot" */
    it("names that route, since the driver reads both as the default database", () => {
      const routes = [
        { organizationId: "org_default", url: "http://u:p@clickhouse.shared:8123/default" },
      ];

      expect(
        privateRoutesOnTheSharedServer({
          sharedUrl: "http://clickhouse.shared:8123",
          routes,
        }).map((r) => r.organizationId),
      ).toEqual(["org_default"]);
    });
  });

  describe("given private routes on their own servers", () => {
    /** @scenario "A private route that names the shared server is warned about at boot" */
    it("names none", () => {
      const routes = [
        { organizationId: "org_db", url: "http://u:p@clickhouse.shared:8123/other_database" },
        { organizationId: "org_own", url: "http://u:p@clickhouse.org-own:8123/langwatch" },
      ];

      expect(privateRoutesOnTheSharedServer({ sharedUrl, routes })).toEqual([]);
    });
  });
});
