import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { lwqlOrganizationKeyHash, planLwqlPushedKeyMap } from "../lwql-pushed-key-map.rules.ts";

const ORGANIZATION = "org-1";
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** 1,205 live projects, the governance project, aggregate C with no key; B is archived. */
function fixture() {
  const live = Array.from({ length: 1205 }, (_, i) => ({ id: `p${i}`, lwqlKey: `key-${i}` }));
  const governance = { id: "governance", lwqlKey: "key-governance" };
  const aggregateC = { id: "C", lwqlKey: "  " };
  const projects = [...live, governance, aggregateC];
  const presentRows = [
    { TenantId: "B", KeyHash: "b-hash" },
    { TenantId: "p0", KeyHash: "stale-hash" },
  ];
  return { projects, presentRows };
}

describe("planning a pushed key map", () => {
  describe("given 1,205 live projects, a governance project, an archived B, a blank C and A under another hash", () => {
    const { projects, presentRows } = fixture();
    const plan = planLwqlPushedKeyMap({
      organizationId: ORGANIZATION,
      projects,
      presentRows,
      serverTenantIds: ["B"],
    });

    /** @scenario "A reconcile inserts every live project's missing row and deletes nothing" */
    it("inserts one organisation-bound row per keyed project, A's correct one included", () => {
      expect(plan.rowsToInsert).toHaveLength(1206);
      expect(plan.rowsToInsert).toContainEqual({
        TenantId: "p0",
        KeyHash: lwqlOrganizationKeyHash({ organizationId: ORGANIZATION, lwqlKey: "key-0" }),
      });
      expect(plan.rowsToInsert.map((row) => row.TenantId)).toContain("governance");
    });

    /** @scenario "A reconcile inserts every live project's missing row and deletes nothing" */
    it("plans no row for B and no deletion, and reports C as skipped", () => {
      expect(plan.rowsToInsert.map((row) => row.TenantId)).not.toContain("B");
      expect(plan.rowsToInsert.map((row) => row.TenantId)).not.toContain("C");
      expect(plan.skippedProjectIds).toEqual(["C"]);
      expect(Object.keys(plan)).not.toContain("rowsToDelete");
    });

    it("reports the tenants on the server that are not live as foreign candidates", () => {
      expect(plan.foreignTenantIds).toEqual(["B"]);
    });
  });

  describe("given every row already present", () => {
    it("plans no insert", () => {
      const projects = [{ id: "p1", lwqlKey: "k1" }];
      const presentRows = [
        {
          TenantId: "p1",
          KeyHash: lwqlOrganizationKeyHash({ organizationId: "o", lwqlKey: "k1" }),
        },
      ];

      const plan = planLwqlPushedKeyMap({
        organizationId: "o",
        projects,
        presentRows,
        serverTenantIds: [],
      });

      expect(plan.rowsToInsert).toEqual([]);
    });
  });
});

describe("hashing a key for a pushed server", () => {
  describe("when project A's row is written", () => {
    const [row] = planLwqlPushedKeyMap({
      organizationId: "org-9",
      projects: [{ id: "A", lwqlKey: "secret-key" }],
      presentRows: [],
      serverTenantIds: [],
    }).rowsToInsert;

    /** @scenario "A pushed row carries a project id and an organisation-bound hash only" */
    it("has exactly TenantId and KeyHash", () => {
      expect(Object.keys(row ?? {}).toSorted()).toEqual(["KeyHash", "TenantId"]);
    });

    it("hashes the organisation-bound string, not the bare key", () => {
      expect(row?.KeyHash).toBe(sha256("lwql:org:v1:org-9:secret-key"));
      expect(row?.KeyHash).not.toBe(sha256("secret-key"));
      expect(row?.KeyHash).toMatch(/^[0-9a-f]{64}$/);
    });

    it("holds no lwqlKey in the row", () => {
      expect(JSON.stringify(row)).not.toContain("secret-key");
    });
  });
});
