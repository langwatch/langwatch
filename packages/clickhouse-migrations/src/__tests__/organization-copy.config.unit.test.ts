/**
 * Where an organization copy reads and writes. Spec:
 * specs/private-dataplane/clickhouse-organization-copy.feature
 */
import { describe, expect, it } from "vitest";

import { resolveOrganizationCopyEndpoints } from "../organization-copy.config.ts";
import { assertDistinctCopyServers } from "../organization-copy.servers.ts";

const shared = { CLICKHOUSE_URL: "https://writer:s%40cret@shared.internal:8443/langwatch" };

describe("given a staged route for the organization", () => {
  describe("when the copy resolves its endpoints", () => {
    /** @scenario "The target comes from the staged route, or the live one after cut-over" */
    it("copies to the staged server and dials the shared server's TLS native port", () => {
      const endpoints = resolveOrganizationCopyEndpoints({
        source: { ...shared, CLICKHOUSE_STAGED_URL__acme__org_1: "https://u:p@managed:8443/lw" },
        organizationId: "org_1",
        label: "acme",
      });

      expect(endpoints).toMatchObject({
        sourceDatabase: "langwatch",
        targetDatabase: "lw",
        targetVariable: "CLICKHOUSE_STAGED_URL__acme__org_1",
        targetStaged: true,
        access: {
          address: "shared.internal:9440",
          secure: true,
          user: "writer",
          password: "s@cret",
        },
      });
    });
  });
});

describe("given the live route after cut-over", () => {
  describe("when the copy resolves its endpoints", () => {
    /** @scenario "The target comes from the staged route, or the live one after cut-over" */
    it("copies to the live server, through the address the environment names", () => {
      const endpoints = resolveOrganizationCopyEndpoints({
        source: {
          ...shared,
          CLICKHOUSE_URL__acme__org_1: "https://u:p@managed:8443/lw",
          CLICKHOUSE_COPY_SOURCE_ADDRESS: "nlb.internal:9440",
        },
        organizationId: "org_1",
        label: "acme",
      });

      expect(endpoints).toMatchObject({
        targetStaged: false,
        access: { address: "nlb.internal:9440" },
      });
    });
  });
});

describe("given a route the copy cannot use", () => {
  describe("when the copy resolves its endpoints", () => {
    /** @scenario "The target comes from the staged route, or the live one after cut-over" */
    it("refuses both routes at once, none, another label and the shared server, naming no secret", () => {
      const resolve =
        (source: Record<string, string>, label = "acme") =>
        () =>
          resolveOrganizationCopyEndpoints({
            source: { ...shared, ...source },
            organizationId: "org_1",
            label,
          });

      expect(
        resolve({
          CLICKHOUSE_URL__acme__org_1: "https://u:p@a:8443/lw",
          CLICKHOUSE_STAGED_URL__acme__org_1: "https://u:p@b:8443/lw",
        }),
      ).toThrow(/Both CLICKHOUSE_STAGED_URL__acme__org_1 and CLICKHOUSE_URL__acme__org_1/);
      expect(resolve({})).toThrow(/Neither/);
      expect(
        resolve({ CLICKHOUSE_STAGED_URL__acme__org_1: "https://u:p@b:8443/lw" }, "other"),
      ).toThrow(/Neither/);
      expect(
        resolve({
          CLICKHOUSE_STAGED_URL__acme__org_1: "https://other:pw@shared.internal:8443/langwatch",
        }),
      ).toThrow(/names the shared server$/);
      expect(
        resolve({
          CLICKHOUSE_STAGED_URL__acme__org_1: "http://shared.internal:8123/langwatch",
        }),
      ).toThrow(/names the shared server$/);
      expect(resolve({})).not.toThrow(/cret/);
    });
  });
});

describe("given a target that the URL check cannot tell from the shared server", () => {
  function serverWithId(id: string) {
    return { query: async () => ({ json: async () => [{ id }] }) } as never;
  }

  describe("when the copy compares the two servers before it writes", () => {
    /** @scenario "The target comes from the staged route, or the live one after cut-over" */
    it("refuses one database on one server and accepts another database beside it", async () => {
      await expect(
        assertDistinctCopyServers({
          source: serverWithId("a"),
          target: serverWithId("a"),
          sourceDatabase: "langwatch",
          targetDatabase: "langwatch",
        }),
      ).rejects.toThrow(/the shared database itself/);
      await expect(
        assertDistinctCopyServers({
          source: serverWithId("a"),
          target: serverWithId("a"),
          sourceDatabase: "langwatch",
          targetDatabase: "langwatch_org",
        }),
      ).resolves.toBeUndefined();
    });
  });
});
