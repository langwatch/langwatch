/**
 * How the copy task sets up a copy to a managed server. The servers are stand-ins: the copy
 * itself runs against real ones in the integration suites.
 * Spec: specs/private-dataplane/clickhouse-organization-copy.feature
 */
import type * as ClickHouse from "@clickhouse/client";
import { ClickHouseOrganizationCopy } from "@langwatch/clickhouse-migrations";
import { afterEach, describe, expect, it, vi } from "vitest";

import { clickhouseCopyOrganization } from "../clickhouse-copy-organization.ts";

/** An empty server that says which one it is and that its cluster has three replicas. */
vi.mock("@clickhouse/client", async (importOriginal) => ({
  ...(await importOriginal<typeof ClickHouse>()),
  createClient: ({ url }: { url: string }) => ({
    query: async ({ query }: { query: string }) => ({
      json: async () => {
        if (query.includes("system.clusters")) return [{ replicas: 3 }];
        return query.includes("serverUUID()") ? [{ id: url }] : [];
      },
    }),
    close: async () => undefined,
  }),
}));

const database = {
  client: {
    organization: { findUnique: async () => ({ id: "org_1" }) },
    project: { findMany: async () => [{ id: "project_a" }] },
  },
};

/** The options the task makes its copy with, for one organization of one project. */
async function copyOptionsFor({ kind }: { kind: "managed" | "self-run" }) {
  const create = vi.spyOn(ClickHouseOrganizationCopy, "create");
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
  await clickhouseCopyOrganization({
    input: {
      environment: {
        CLICKHOUSE_URL: "http://shared.invalid:8123/langwatch",
        CLICKHOUSE_CLUSTER: "shared_cluster",
        CLICKHOUSE_STAGED_URL__acme__org_1: "https://u:p@own.invalid:8443/langwatch",
        CLICKHOUSE_SERVER_KIND__acme__org_1: kind,
        CLICKHOUSE_COPY_TARGET_ADDRESS: "own.invalid:9440",
      },
      connections: { database: database as never },
    },
    args: ["--org", "org_1", "--label", "acme"],
  });
  return create.mock.calls[0]?.[0];
}

afterEach(() => vi.restoreAllMocks());

describe("given a staged server for one organization", () => {
  describe("when the copy task runs", () => {
    /** @scenario "The task lets shared write to a managed server" */
    it("makes shared the writer for a managed server, on that server's cluster", async () => {
      expect(await copyOptionsFor({ kind: "managed" })).toMatchObject({
        push: true,
        targetCluster: "default",
        targetReplicas: 3,
        access: { address: "own.invalid:9440", secure: true },
        tenantIds: ["org_1", "project_a"],
      });
    });

    /** @scenario "The task lets shared write to a managed server" */
    it("lets a self-run server read shared itself", async () => {
      const options = await copyOptionsFor({ kind: "self-run" });

      expect(options?.push).toBeUndefined();
      expect(options?.access.address).toContain("shared.invalid");
    });
  });
});
