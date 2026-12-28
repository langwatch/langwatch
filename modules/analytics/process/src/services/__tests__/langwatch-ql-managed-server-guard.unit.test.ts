/**
 * The managed guard over a server that keeps its users and functions per replica.
 * @see specs/private-dataplane/clickhouse-managed-server.feature
 */
import { createTestLogger } from "@langwatch/test-harness";
import { describe, expect, it } from "vitest";

import {
  LangWatchQLManagedServerGuardService,
  LwqlManagedServerUnprovenError,
  type ManagedServerStatements,
} from "../langwatch-ql-managed-server-guard.service.ts";

/** A server of `hosts` replicas on which a created object shows on `reached` of them. */
function managedServer({
  hosts,
  reached = hosts,
  replicaCount = hosts,
  refusesCreate = false,
}: {
  hosts: number;
  reached?: number;
  replicaCount?: number;
  refusesCreate?: boolean;
}) {
  const held = new Set<string>();
  const commands: string[] = [];
  const reads: string[] = [];
  const statements: ManagedServerStatements = {
    queryRows: async (sql) => {
      if (/user_directories|system\.zookeeper/.test(sql)) throw new Error("ACCESS_DENIED");
      if (sql.includes("system.replicas")) return [{ max_total_replicas: String(replicaCount) }];
      if (sql.includes("system.clusters")) {
        return [{ cluster_name: "default", host_count: String(hosts) }];
      }
      reads.push(sql);
      const name = /name = '([^']+)'/.exec(sql)?.[1] ?? "";
      return [{ hosts: held.has(name) ? String(reached) : "0" }];
    },
    command: async (sql) => {
      commands.push(sql);
      const [, verb, name = ""] =
        /^(CREATE|DROP) (?:USER|FUNCTION) (?:IF EXISTS )?(\w+)/.exec(sql) ?? [];
      if (verb === "DROP") held.delete(name);
      if (verb === "CREATE") {
        if (refusesCreate) {
          throw Object.assign(new Error("not enough privileges"), { type: "ACCESS_DENIED" });
        }
        held.add(name);
      }
    },
  };
  return { statements, held, commands, reads };
}

const guard = () =>
  LangWatchQLManagedServerGuardService.create({
    logger: createTestLogger().logger,
    sleep: async () => undefined,
  });

describe("given a managed server of three replicas", () => {
  describe("when a created user shows on every replica", () => {
    /** @scenario "A managed server proves that users replicate by creating one" */
    it("passes after reading each replica, with a user no host may sign in as, and drops it", async () => {
      const server = managedServer({ hosts: 3 });

      await expect(guard().assertUsersReplicate(server.statements)).resolves.toBeUndefined();

      expect(server.reads[0]).toContain("clusterAllReplicas('default', system.users)");
      expect(server.commands[0]).toMatch(/^CREATE USER lwql_probe_\w+ .* HOST NONE$/);
      expect(server.commands).toHaveLength(2);
      expect(server.held.size).toBe(0);
    });
  });

  describe("when a created user shows on two of them", () => {
    /** @scenario "A managed server proves that users replicate by creating one" */
    it("refuses with the counts and still drops the user", async () => {
      const server = managedServer({ hosts: 3, reached: 2 });

      const error: unknown = await guard()
        .assertUsersReplicate(server.statements)
        .catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(LwqlManagedServerUnprovenError);
      expect(error).toMatchObject({ created: "user", seenOn: 2, replicas: 3 });
      expect(server.held.size).toBe(0);
    });
  });

  describe("when more replicas exist than its cluster reaches", () => {
    /** @scenario "A managed server proves that users replicate by creating one" */
    it("refuses before it creates anything", async () => {
      const server = managedServer({ hosts: 1, replicaCount: 3 });

      await expect(guard().assertUsersReplicate(server.statements)).rejects.toMatchObject({
        created: "cluster",
        seenOn: 1,
        replicas: 3,
      });
      expect(server.commands).toEqual([]);
    });
  });

  describe("when a function is created on it", () => {
    /** @scenario "App functions replicate where a throwaway function reaches every replica" */
    it("answers yes when all show it, no when one does not, and drops it both times", async () => {
      const all = managedServer({ hosts: 3 });
      const some = managedServer({ hosts: 3, reached: 1 });

      expect(await guard().functionsReplicate(all.statements)).toBe(true);
      expect(await guard().functionsReplicate(some.statements)).toBe(false);
      expect([...all.held, ...some.held]).toEqual([]);
    });
  });
});

describe("given a managed server that refuses CREATE FUNCTION", () => {
  describe("when provisioning asks whether app functions are safe", () => {
    /** @scenario "App functions replicate where a throwaway function reaches every replica" */
    it("answers no instead of stopping the provisioning", async () => {
      const server = managedServer({ hosts: 1, refusesCreate: true });

      expect(await guard().functionsReplicate(server.statements)).toBe(false);
    });
  });
});

describe("given a managed server that refuses CREATE USER", () => {
  describe("when the guard runs", () => {
    /** @scenario "A managed server proves that users replicate by creating one" */
    it("fails instead of passing unproven", async () => {
      const server = managedServer({ hosts: 1, refusesCreate: true });

      await expect(guard().assertUsersReplicate(server.statements)).rejects.toMatchObject({
        type: "ACCESS_DENIED",
      });
    });
  });
});
