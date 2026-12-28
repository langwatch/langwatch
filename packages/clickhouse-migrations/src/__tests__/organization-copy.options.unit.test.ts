/**
 * The copy options refused before any statement runs. Spec:
 * specs/private-dataplane/clickhouse-organization-copy.feature
 */
import { describe, expect, it } from "vitest";

import { ClickHouseOrganizationCopy } from "../organization-copy.ts";

const base = {
  source: {} as never,
  target: {} as never,
  sourceDatabase: "own",
  targetDatabase: "langwatch",
  access: { address: "own:9000", secure: false, user: "default", password: "" },
  tenantIds: ["org_acme", "project_a"],
  window: {},
  targetTakesWrites: false,
};

describe("given a copy into shared", () => {
  describe("when it is created", () => {
    /** @scenario "Every write to shared is scoped to the organization's tenant ids" */
    it("refuses no tenant ids and an empty tenant id, which would match rows no organization owns", () => {
      expect(() => ClickHouseOrganizationCopy.create({ ...base, tenantIds: [] })).toThrow(
        /No tenant ids/,
      );
      expect(() =>
        ClickHouseOrganizationCopy.create({ ...base, tenantIds: ["org_acme", " "] }),
      ).toThrow(/empty tenant id/);
    });

    /** @scenario "A copy back refuses the organization's old rows on shared unless told to replace them" */
    it("replaces existing rows only in a full copy to a target that takes none of the organization's writes", () => {
      expect(() =>
        ClickHouseOrganizationCopy.create({ ...base, replaceExisting: true }),
      ).not.toThrow();
      expect(() =>
        ClickHouseOrganizationCopy.create({
          ...base,
          replaceExisting: true,
          window: { until: "2026-12-18T12:00:00Z" },
        }),
      ).toThrow(/takes no --since or --until/);
      expect(() =>
        ClickHouseOrganizationCopy.create({
          ...base,
          replaceExisting: true,
          targetTakesWrites: true,
        }),
      ).toThrow(/would drop them/);
    });
  });
});
