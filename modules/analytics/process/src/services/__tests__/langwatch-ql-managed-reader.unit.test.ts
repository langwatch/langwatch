/**
 * The managed reader's former row policies on a server whose replicas do not show the new ones at
 * the same time.
 * @see specs/private-dataplane/clickhouse-managed-server.feature
 */
import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it } from "vitest";

import { LangWatchQLManagedReaderService } from "../langwatch-ql-managed-reader.service.ts";

const READER = "langwatch_lwql_0123456789ab";
const NAMES = {
  database: "acme_db",
  restrictedUser: READER,
  settingsProfile: `${READER}_profile`,
  keyMapTable: "lwql_project_keys",
  tenantSetting: "SQL_api_key_hash",
};

/** Three replicas; each read of the policies finds the new one on the next number of `shownOn`. */
async function dropped({ shownOn }: { shownOn: readonly number[] }) {
  const commands: string[] = [];
  const reads: string[] = [];
  const service = LangWatchQLManagedReaderService.create({
    logger: createTestLogger().logger,
    sleep: async () => undefined,
  });
  await service.dropFormerPolicies({
    names: NAMES,
    sourceDatabase: "acme_db",
    statements: {
      queryRows: async (sql) => {
        if (sql.includes("system.clusters")) return [{ cluster_name: "default", host_count: "3" }];
        const hosts = shownOn[Math.min(reads.length, shownOn.length - 1)];
        reads.push(sql);
        const policy = { table: "trace_summaries", readers: "1" };
        return [
          { ...policy, name: `${READER}_trace_summaries_tenant`, hosts: String(hosts) },
          { ...policy, name: "trace_summaries_tenant", hosts: "3" },
        ];
      },
      command: async (sql) => {
        commands.push(sql);
      },
    },
  });
  return { commands, reads };
}

describe("given a managed server of three replicas and a policy with the former name", () => {
  describe("when two of them show the new policy at first", () => {
    /** @scenario "A former row policy stays until every replica has the new one" */
    it("waits for the third one, then drops the former policy", async () => {
      const { commands, reads } = await dropped({ shownOn: [2, 2, 3] });

      expect(reads).toHaveLength(3);
      expect(reads[0]).toContain("clusterAllReplicas('default', system.row_policies)");
      expect(commands).toEqual([
        "DROP ROW POLICY IF EXISTS trace_summaries_tenant ON acme_db.trace_summaries",
      ]);
    });
  });

  describe("when the third one never shows it", () => {
    /** @scenario "A former row policy stays until every replica has the new one" */
    it("keeps the former policy", async () => {
      expect((await dropped({ shownOn: [2] })).commands).toEqual([]);
    });
  });
});
