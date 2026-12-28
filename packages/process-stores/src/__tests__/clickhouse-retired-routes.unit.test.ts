/**
 * @see specs/private-dataplane/clickhouse-organization-copy.feature
 * The retired family the stores read at boot: which organizations moved back to shared, and from
 * which labelled server. Only the name counts, never the URL.
 */
import { describe, expect, it } from "vitest";

import { clickhouseRouteFamilyOf } from "../clickhouse-routes.ts";

describe("the retired ClickHouse route family", () => {
  describe("given an organization moved back to shared", () => {
    /** @scenario "The flip back serves the organization from shared at once" */
    it("names the organization and the label it moved back from, and routes nothing", () => {
      const family = clickhouseRouteFamilyOf(
        new Map(),
        new Map([["CLICKHOUSE_RETIRED_URL__acme__org_1", "http://retired.invalid:8123"]]),
      );

      expect(family.retired).toEqual([{ organizationId: "org_1", label: "acme" }]);
      expect(family.routes).toEqual([]);
    });
  });

  describe("given a retired URL that does not parse", () => {
    it("still names the organization and its label", () => {
      const family = clickhouseRouteFamilyOf(
        new Map(),
        new Map([["CLICKHOUSE_RETIRED_URL__acme__org_1", "not a url"]]),
      );

      expect(family.retired).toEqual([{ organizationId: "org_1", label: "acme" }]);
    });
  });

  describe("given no retired family", () => {
    it("names no organization", () => {
      expect(clickhouseRouteFamilyOf(new Map()).retired).toEqual([]);
    });
  });
});
