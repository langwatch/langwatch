/** @see specs/private-dataplane/clickhouse-managed-server.feature */
import { describe, expect, it } from "vitest";

import { managedStatementShare, statementLimitsOf } from "../queryLimit.ts";

const row = (name: string, max: string) => ({ name, max });

describe("statementLimitsOf", () => {
  describe("given a server that limits all users together and not the caller", () => {
    /** @scenario "A process sends a managed server no more statements than its share of the limit" */
    it("answers the limit that is set, the lowest one when several are", () => {
      const allUsers = row("max_concurrent_queries_for_all_users", "100");

      expect(statementLimitsOf([allUsers, row("max_concurrent_queries_for_user", "0")])).toEqual({
        total: 100,
      });
      expect(
        statementLimitsOf([
          allUsers,
          row("max_concurrent_queries_for_user", "40"),
          row("max_concurrent_queries", "147"),
        ]),
      ).toEqual({ total: 40 });
    });
  });

  describe("given a server with a limit for one kind of statement", () => {
    /** @scenario "A limit on one kind of statement bounds only that kind" */
    it("keeps it apart from the limit on all statements", () => {
      const limits = statementLimitsOf([
        row("max_concurrent_queries", "147"),
        row("max_concurrent_select_queries", "100"),
        row("max_concurrent_insert_queries", "50"),
      ]);

      expect(limits).toEqual({ total: 147, read: 100, insert: 50 });
    });
  });

  describe("given a server that sets no limit", () => {
    it("answers none", () => {
      expect(statementLimitsOf([row("max_concurrent_queries", "0")])).toEqual({});
      expect(statementLimitsOf([])).toEqual({});
    });
  });
});

describe("managedStatementShare", () => {
  describe("given a server that runs 100 statements at once", () => {
    const limits = { total: 100 };

    /** @scenario "A process sends a managed server no more statements than its share of the limit" */
    it("divides 70 of them between the processes, keeping two for each", () => {
      const share = (replicas: number) =>
        managedStatementShare({ configured: 40, limits, fleet: { replicas } }).total;

      expect(share(5)).toBe(14);
      expect(share(25)).toBe(2);
      expect(share(60)).toBe(2);
    });

    /** @scenario "A process sends a managed server no more statements than its share of the limit" */
    it("never goes above what the deployment configured", () => {
      expect(managedStatementShare({ configured: 20, limits })).toEqual({ total: 20 });
      expect(managedStatementShare({ configured: 1, limits })).toEqual({ total: 1 });
      expect(managedStatementShare({ configured: 64, limits: {} })).toEqual({ total: 64 });
    });
  });

  describe("given three nodes that each run 147 statements, 100 of them reads", () => {
    const limits = { total: 147, read: 100 };

    /** @scenario "A managed server of several nodes is sent the share of all of them" */
    it("divides what the nodes run together between the processes", () => {
      const share = managedStatementShare({
        configured: 40,
        limits,
        nodes: 3,
        fleet: { replicas: 25 },
      });

      expect(share).toEqual({ total: 12, read: 8 });
    });

    /** @scenario "A limit on one kind of statement bounds only that kind" */
    it("keeps the reads of every process within the limit on reads, on one node too", () => {
      const share = managedStatementShare({ configured: 40, limits, fleet: { replicas: 25 } });

      expect(share).toEqual({ total: 4, read: 2 });
    });
  });
});
