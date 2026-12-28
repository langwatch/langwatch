/** @see specs/private-dataplane/clickhouse-managed-server.feature */
import { describe, expect, it } from "vitest";

import { managedStatementShare, queryLimitOf } from "../queryLimit.ts";

describe("queryLimitOf", () => {
  describe("given a server that limits all users together and not the caller", () => {
    /** @scenario "A process sends a managed server no more statements than its share of the limit" */
    it("answers the limit that is set, the lower one when both are", () => {
      expect(queryLimitOf([{ max: "100" }, { max: "0" }])).toBe(100);
      expect(queryLimitOf([{ max: "100" }, { max: "40" }])).toBe(40);
    });
  });

  describe("given a server that sets no limit", () => {
    it("answers none", () => {
      expect(queryLimitOf([{ max: "0" }, { max: "0" }])).toBeUndefined();
      expect(queryLimitOf([])).toBeUndefined();
    });
  });
});

describe("managedStatementShare", () => {
  describe("given a server that runs 100 statements at once", () => {
    /** @scenario "A process sends a managed server no more statements than its share of the limit" */
    it("divides 70 of them between the processes, keeping two for each", () => {
      const share = (replicas: number) =>
        managedStatementShare({ configured: 40, limit: 100, fleet: { replicas } });

      expect(share(5)).toBe(14);
      expect(share(25)).toBe(2);
      expect(share(60)).toBe(2);
    });

    /** @scenario "A process sends a managed server no more statements than its share of the limit" */
    it("never goes above what the deployment configured", () => {
      expect(managedStatementShare({ configured: 20, limit: 100 })).toBe(20);
      expect(managedStatementShare({ configured: 1, limit: 100 })).toBe(1);
      expect(managedStatementShare({ configured: 64, limit: undefined })).toBe(64);
    });
  });
});
