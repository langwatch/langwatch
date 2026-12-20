/**
 * The staged family names a server being filled before cut-over; routing never reads it.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import { describe, expect, it } from "vitest";

import {
  parseRetiredRoutingTable,
  parseRoutingTable,
  parseStagedRoutingTable,
} from "../tenancy.ts";

const environment = {
  CLICKHOUSE_URL: "http://shared:8123/langwatch",
  CLICKHOUSE_STAGED_URL__acme__org_1: "https://u:p@managed:8443/langwatch",
  CLICKHOUSE_URL__beta__org_2: "http://private:8123/langwatch",
};

describe("given a staged route beside a live one", () => {
  describe("when the routing variables are parsed", () => {
    /** @scenario "A staged route is parsed apart from the live routes" */
    it("maps the staged organization only in the staged family", () => {
      const staged = parseStagedRoutingTable(environment);
      const live = parseRoutingTable(environment);

      expect([...staged.routes]).toEqual([["org_1", "https://u:p@managed:8443/langwatch"]]);
      expect(staged.variables?.get("org_1")).toBe("CLICKHOUSE_STAGED_URL__acme__org_1");
      expect([...live.routes.keys()]).toEqual(["org_2"]);
    });
  });
});

describe("given a retired route beside a live one", () => {
  describe("when the routing variables are parsed", () => {
    /** @scenario "A retired route is never routed to" */
    it("maps the retired organization only in the retired family", () => {
      const withRetired = {
        ...environment,
        CLICKHOUSE_RETIRED_URL__gamma__org_3: "https://u:p@old:8443/langwatch",
      };

      const retired = parseRetiredRoutingTable(withRetired);
      const live = parseRoutingTable(withRetired);

      expect([...retired.routes]).toEqual([["org_3", "https://u:p@old:8443/langwatch"]]);
      expect(retired.variables?.get("org_3")).toBe("CLICKHOUSE_RETIRED_URL__gamma__org_3");
      expect([...live.routes.keys()]).toEqual(["org_2"]);
    });
  });
});
